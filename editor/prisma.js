// PRISMA Screening Tool (PRISM) -- standalone evidence-grounded screening instrument.
// The screening view is built around reading and searching the paper's original full text
// (the Paper layer; the generated knowledge distillate is a separate reference layer) and
// pinning found passages as Belege (evidence) on categories. Agreement metrics live outside
// the tool (ADR-014/017, PRISMA-trAIce M9/R2 by reference).
//
// One workspace with two modes, Lesen and Bearbeiten (ADR-042). Each paper shows its
// Human screening starts with the reviewer's saved record, a consolidated expert
// decision or an empty draft. Agent assessments stay separate (ADR-044).
// Persistence: after an explicit reviewer key, File System Access writes one JSON per
// reviewer into docs/data/screening/<reviewer>.json.
// Runs on prisma.html via the window.EC shim from prisma-data.js.
// See knowledge/specification.md (requirements, ADRs, design system), knowledge/data.md.

(function() {
'use strict';

let EC = window.EC;
// What a host application adds: names of its formats, search terms, extra columns of its
// export. The editor itself knows no topic. knowledge/specification.md lists the fields.
const HOST = window.__REVIEW_HOST__ || {};
const FORMAT = HOST.format || 'slrcrafter';
let project = null;
let groupLabels = HOST.groupLabels || [];
let initialized = false;
let acceptanceMode = null;
let trialMode = false;
let runActor = 'human';
let editMode = false; // session-only opt-in; a normal reload always starts with reading
const FS_NATIVE = typeof window.showDirectoryPicker === 'function';
let fsOverride = null; // test seam for the capability branches
function fsSupported() { return fsOverride === null ? FS_NATIVE : fsOverride; }

// Constants

// Populated once from docs/data/category_schema.json. The arrays and maps retain
// their identity so the production UI and the exposed test surface share one schema.
const CAT_GROUPS = []; // { key, cats } in the order of the schema
const ALL_CATS = [];
const CAT_LABELS = {};
const CAT_DEFS = {};
const CAT_NEGATIVE = {}; // codebook examples_negative, shown verbatim beside the toggle while editing
const CAT_COLOR = {};
const EXCLUSION_REASONS = [];
const EXCLUSION_LABELS = {};
const FORMAL_REASONS = []; // reasons about the record, not the content (ADR-048)

function applyCategorySchema() {
    const schema = window.__CATEGORY_SCHEMA__ ||
        (EC && EC.getCategorySchema ? EC.getCategorySchema() : null);
    const categories = schema && Array.isArray(schema.categories) ? schema.categories : [];
    const groups = schema && schema.groups ? schema.groups : {};
    const groupKeys = Object.keys(groups);
    if (!categories.length || !groupKeys.length || !groupKeys.every(function(key) { return Array.isArray(groups[key]); }) ||
            !Array.isArray(schema.exclusion_reasons)) {
        throw new Error('Kategorieschema nicht geladen (docs/data/category_schema.json).');
    }
    CAT_GROUPS.splice(0, CAT_GROUPS.length, ...groupKeys.map(function(key) { return { key: key, cats: groups[key] }; }));
    ALL_CATS.splice(0, ALL_CATS.length, ...groupKeys.flatMap(function(key) { return groups[key]; }));
    EXCLUSION_REASONS.splice(0, EXCLUSION_REASONS.length, ...schema.exclusion_reasons);
    FORMAL_REASONS.splice(0, FORMAL_REASONS.length, ...(schema.formal_exclusion_reasons || []));
    [CAT_LABELS, CAT_DEFS, CAT_NEGATIVE, CAT_COLOR, EXCLUSION_LABELS].forEach(function(map) {
        Object.keys(map).forEach(function(key) { delete map[key]; });
    });
    categories.forEach(function(category) {
        CAT_LABELS[category.key] = category.label;
        CAT_DEFS[category.key] = category.definition;
        CAT_NEGATIVE[category.key] = Array.isArray(category.examples_negative) ? category.examples_negative.slice() : [];
        CAT_COLOR[category.key] = category.color;
    });
    const labels = schema.exclusion_reason_labels || {};
    schema.exclusion_reasons.forEach(function(code) { EXCLUSION_LABELS[code] = labels[code] || code.replace(/_/g, ' '); });
    rematchPeers();
}

function reasonLabel(code) { return EXCLUSION_LABELS[code] || String(code || '').replace(/_/g, ' '); }

// The confirmation reason for a consolidated expert Exclude (ADR-042). It lets an
// expert exclusion be confirmed without inventing a substantive reason.
const EXPERT_EXCLUSION_REASON = 'Consolidated_expert_exclusion';

// The headless harness injects the built schema before evaluating this file and
// exercises pure functions without starting the full application.
if (window.__CATEGORY_SCHEMA__) applyCategorySchema();

const LS_KEY = FORMAT + '-state/0.2';
// 0.4 is the isolated capture shape of agent trial runs and historical files. A file
// whose records all carry the embedded provenance and lifecycle contract is written as
// 0.5, which is what new human records from PRISM satisfy (ADR-042).
const REVIEWER_SCHEMA = FORMAT + '-reviewer/0.4';
const GOVERNED_SCHEMA = FORMAT + '-reviewer/0.5';
function isReviewerSchema(schema, last) {
    const version = String(schema || '').split(FORMAT + '-reviewer/0.');
    return version.length === 2 && !version[0] && /^[1-5]$/.test(version[1]) && Number(version[1]) <= last;
}
// Additive envelope extension (ADR-040). The reviewer schema is untouched, so an
// existing 0.5 record stays valid and an older reader ignores the extra block.
const VERIFICATION_SCHEMA = FORMAT + '-verification/0.1';
const SEED = 'seed'; // built-in reviewer = the existing expert assessment (paper.human)
const REVIEWER_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{1,11}$/;
// The split of open papers between reviewers lives beside the reviewer files as
// docs/data/screening/assignment.json; it is read, never written by PRISM.
const ASSIGNMENT_KEY = 'assignment';
const ASSIGNMENT_SCHEMA = FORMAT + '-assignment/1.0';
// Keys that name built-in tracks or files. 'seed' collides with the expert reference,
// 'acceptance' with the read-only review fixture and 'assignment' with the split.
const RESERVED_KEYS = [SEED, 'acceptance', ASSIGNMENT_KEY];
// Productive agent tracks served with the working application. Read mode loads them
// over HTTP so the corpus list can show agent records without a connected folder; a
// connected folder supersedes them. They are never written by PRISM.
const SERVED_AGENT_TRACKS = HOST.agentTracks || [];
const LIFECYCLE_LABELS = {
    identified: 'identifiziert',
    curated: 'kuratiert',
    'agent-annotated': 'agentisch kodiert',
    'ai-agent-reviewed': 'KI-geprüft',
    verified: 'fachlich verifiziert',
    'publication-approved': 'zur Veröffentlichung freigegeben'
};
const RESULT_LABELS = {
    accepted: 'bestätigt',
    corrected_and_accepted: 'korrigiert und bestätigt',
    changes_requested: 'Änderungen angefordert',
    rejected: 'abgelehnt',
    approved: 'freigegeben'
};
const LIFECYCLE_STATES = [];
const LIFECYCLE_NEXT = {};
const LIFECYCLE_TRANSITIONS = {};
const VERIFICATION_RESULTS = [];
const VERSION_LABELS = {};
const PEER_REVIEW_LABELS = {
    peer_reviewed: 'Peer-Review abgeschlossen',
    under_review: 'im Peer-Review',
    not_peer_reviewed: 'kein Peer-Review',
    not_established: 'Peer-Review nicht belegt'
};

function applyWorkVersionContract() {
    const contract = EC && EC.getWorkVersionContract ? EC.getWorkVersionContract() : null;
    const types = contract && Array.isArray(contract.version_types) ? contract.version_types : [];
    Object.keys(VERSION_LABELS).forEach(function(key) { delete VERSION_LABELS[key]; });
    types.forEach(function(item) { VERSION_LABELS[item.key] = item.label_de || item.key; });
}

function versionLabel(value) { return VERSION_LABELS[value] || value || 'Version ungeklärt'; }
function peerReviewLabel(value) { return PEER_REVIEW_LABELS[value] || 'Peer-Review nicht belegt'; }

// Binds a record that carries no Work-Version identity yet. An existing binding is
// provenance of what was read and is never rebound to the current corpus version;
// validateReviewerPayload reports a mismatch instead.
function bindRecordIdentity(record, paper) {
    if (!paper.work_id || !paper.version_id) return record;
    if (!record.work_id || !record.version_id) {
        record.work_id = paper.work_id;
        record.version_id = paper.version_id;
        record.version_type = paper.version_type || 'unknown';
        record.preferred_version_id = paper.preferred_version_id || paper.version_id;
        record.selected_version_is_preferred = !!paper.is_preferred_version;
    }
    Object.keys(record.evidence || {}).forEach(function(category) {
        (record.evidence[category] || []).forEach(function(item) {
            if (item.work_id && item.version_id) return;
            item.paper_id = paper.id;
            item.work_id = record.work_id;
            item.version_id = record.version_id;
        });
    });
    return record;
}

function paperIdentityReady(paper) {
    return !!(paper && paper.work_id && paper.version_id);
}

function paperIdentityRequired(paper) {
    return !!(paper && Object.prototype.hasOwnProperty.call(paper, 'identity_basis'));
}

function applyLifecycleContract() {
    const contract = window.__LIFECYCLE_CONTRACT__ ||
        (EC && EC.getLifecycleContract ? EC.getLifecycleContract() : null);
    if (!contract || contract.record_schema !== GOVERNED_SCHEMA ||
            !Array.isArray(contract.states) || !Array.isArray(contract.transitions) ||
            !Array.isArray(contract.verification_results)) {
        throw new Error('Lifecycle-Vertrag nicht geladen (docs/data/screening_lifecycle_contract.json).');
    }
    LIFECYCLE_STATES.splice(0, LIFECYCLE_STATES.length, ...contract.states);
    VERIFICATION_RESULTS.splice(0, VERIFICATION_RESULTS.length, ...contract.verification_results);
    Object.keys(LIFECYCLE_NEXT).forEach(function(key) { delete LIFECYCLE_NEXT[key]; });
    Object.keys(LIFECYCLE_TRANSITIONS).forEach(function(key) { delete LIFECYCLE_TRANSITIONS[key]; });
    contract.transitions.forEach(function(transition) {
        LIFECYCLE_TRANSITIONS[transition.from + '→' + transition.to] = transition;
        if (transition.from === 'ai-agent-reviewed' || transition.from === 'verified')
            LIFECYCLE_NEXT[transition.from] = transition.to;
    });
}

if (window.__LIFECYCLE_CONTRACT__) applyLifecycleContract();

// State

const state = {
    reviewer: null,        // explicit filename-safe reviewer key; drives the data file
    index: 0,
    readMode: 'full',      // reading layer: 'full' (paper text) or 'ai' (LLM knowledge distillate)
    reviewers: {},         // reviewerKey -> { paperId -> decision }
    disclosure: {},        // in-memory disclosure parameters for disclosureMarkdown (operator utility)
    statusFilter: 'alle',  // corpus list: 'alle' | 'offen' | 'erfasst'
    assigneeFilter: 'alle', // corpus list: 'alle' | an assignee key of the assignment file
    catFilter: []          // corpus list: categories the current annotation must carry (AND)
};

let papers = [];
let dirHandle = null;          // connected File System Access directory handle (what the picker returned)
let screeningHandle = null;    // docs/data/screening within it: where reviewer files are read and written
let connectScope = 'screening'; // 'root' when the picked folder is the repo root, else 'screening'
let storedHandleAvailable = false;
// A connection resolves the folder and merges its files before PRISM may write. Without
// this guard a save between the two steps would replace the file with the browser state.
let connecting = false;
let folderIdentity = null;     // name of the connected folder; the browser snapshot belongs to it
let reviewerFileErrors = {};   // reviewerKey -> blocking read/validation error for an existing file
let reviewerConflicts = {};    // reviewerKey -> { pid, disk, local } awaiting an explicit choice
let reviewerRecoveryPending = {}; // reviewerKey -> browser records newer than the connected file
const reviewerEnvelopes = {};  // reviewerKey -> loaded top-level JSON, preserved across decision writes
const quarantinedRecords = {}; // reviewerKey -> { paperId -> record } kept verbatim on write, not loaded
const lastDiskText = {};       // reviewerKey -> file text last read or written in this session
// The reviewer verifies the productive agent track, so the subject record and the file
// that receives the verification event are different files. agentTrack holds a deep
// copy: a display projection can never reach a track a save would serialize.
let agentTrack = { reviewer: null, records: {} };
let servedAgentEnvelope = null; // HTTP-served agent track, used while no folder supplies one
let assignment = null;          // { reviewers: [{ key, label }], byPaper: { paperId -> key } } or null
let peerTracks = {};            // reviewer key -> { label, records } read-only, see loadPeerTracks
let localServer = null;         // { name, path, reviewers } of the clone serving this page, null elsewhere
const verificationRecords = {}; // reviewerKey -> verification events this reviewer recorded
// Unsaved drafts per reviewer and paper. A draft starts as a copy of the current annotation and is
// kept (and persisted in the browser) only once the reviewer changes something.
const drafts = {};
function draftKey(pid, reviewer = state.reviewer) {
    return reviewer + ':' + pid;
}
let corpusIndex = null;        // id -> { t, ay, kd, src, n, x } for corpus full-text search
let corpusIndexPromise = null;
let corpusQuery = '';          // current corpus-wide search (left pane)
const textCache = {};            // paperId -> raw knowledge-doc markdown (or null)
const fullTextCache = {};        // paperId -> cleaned Docling full text (or null)
let fulltextManifest = null;     // id -> { src, chars, work_id, version_id }; null until loaded, {} if absent
// Analysis coding vocabulary (FR-14, ADR-026): the categories.yaml
// analysis_fields block, served as docs/data/analysis_fields.json (built by
// src/publish/build_analysis_fields.py). anFields is the single source the panel's
// closed selections read from; there is no hand-kept second list in this file.
let anFields = [];               // [ { name, multi, values[, optional, binding_when, free_text, label, value_labels] } ]
let anStudyTypes = [];
let anStudyTypeLabels = {};
let anVocabVersion = '';
let docHtmlCurrent = '';       // rendered HTML of the active layer (for re-highlight)
let docHtmlPaper = '';         // rendered paper layer (verbatim text)
let docHtmlAi = '';            // rendered AI-extraction layer (machine knowledge doc), '' when absent
let docMarks = [], docMarkIdx = 0;
let appliedInTextQuery = '';
let pendingInText = null;      // in-text query to apply once the document has loaded
let pinTerm = '', pinSnippet = '', pinOrigin = 'human'; // pinOrigin = source layer of the staged snippet
let pinReturnFocus = null, pinKeyHandler = null, pinOutsideHandler = null;
let focusReadingOnRender = false; // move focus to the paper heading after a paper switch (a11y)
let renderedPaperId = null;
let pageListenersBound = false;      // the page-wide Ctrl+S and history listeners are attached once
let railStep = 'assess';       // 'assess' | 'analysis': the Include analysis coding is its own step
let readToken = 0;             // monotonic load token; a reading response for a stale token is dropped
let readingPending = false;    // true between a reading load and its applied response; commit waits for it
let currentTextSource = 'none'; // paper-layer text actually shown: 'raw' | 'abstract' | 'none' (ADR-027)
let saveStatus = { kind: 'needs-reviewer', message: 'Kürzel festlegen.' };
let sessionActivity = null;    // one activity id per editing session for verification events
let editChannel = null;        // BroadcastChannel that detects a second editing tab
let secondTabNotice = '';

// the in-progress (pre-commit) decision for the open paper
let work = emptyWork(null);

function emptyWork(pid) {
    return { pid: pid, cats: {}, override: false, reason: null, overrideReason: null, evidence: {},
        analysis: undefined, seed: null, expertBasis: null, derivedFromExpert: false, dirty: false };
}

function curDec() {
    if (!state.reviewer) return {};
    if (!state.reviewers[state.reviewer]) {
        if (!canEdit()) return {};
        state.reviewers[state.reviewer] = {};
    }
    return state.reviewers[state.reviewer];
}

// Test and integration seam: an empty draft for a paper, replacing any stored one.
function resetWork(p) {
    work = emptyWork(p.id);
    if (p && p.id) delete drafts[draftKey(p.id)];
    return work;
}

function canEdit() { return editMode && !acceptanceMode; }

function setEditMode(enabled) {
    if (acceptanceMode) return false;
    editMode = !!enabled;
    closePinMenu();
    railStep = 'assess';
    // The draft stays in memory; leaving edit mode never commits it.
    if (canEdit()) announceEditing();
    if (initialized) {
        renderShell();
        renderScreening();
        if (canEdit()) {
            focusDataInline();
            if (!trialMode && !screeningHandle) restoreRepoConnection();
        } else {
            const reader = document.getElementById('pt-read-mode') || document.getElementById('pt-edit-mode');
            if (reader) reader.focus();
        }
    }
    return canEdit();
}

function sessionActivityId() {
    if (!sessionActivity) sessionActivity = 'prism-session-' + verificationEventId().replace(/^prism-/, '');
    return sessionActivity;
}

// Two tabs editing with the same key would overwrite each other's file. The channel
// only warns; the re-read before every write is what prevents the loss.
function announceEditing() {
    if (trialMode || typeof window.BroadcastChannel !== 'function') return;
    try {
        if (!editChannel) {
            editChannel = new window.BroadcastChannel(FORMAT + '-editing');
            editChannel.onmessage = function(event) {
                const data = event && event.data;
                if (!data || !canEdit()) return;
                if (data.type === 'editing' && data.reviewer && data.reviewer === state.reviewer) {
                    secondTabNotice = 'PRISM ist mit diesem Kürzel in einem zweiten Tab zum Bearbeiten geöffnet.';
                    editChannel.postMessage({ type: 'present', reviewer: state.reviewer });
                    renderData(document.getElementById('pt-data-inline'));
                } else if (data.type === 'present' && data.reviewer === state.reviewer) {
                    secondTabNotice = 'PRISM ist mit diesem Kürzel in einem zweiten Tab zum Bearbeiten geöffnet.';
                    renderData(document.getElementById('pt-data-inline'));
                }
            };
        }
        if (state.reviewer) editChannel.postMessage({ type: 'editing', reviewer: state.reviewer });
    } catch (e) { editChannel = null; }
}

// Persistence: localStorage cache + File System Access (repo files)

function exportName() { return project ? 'Bewertungen' : 'Testdaten'; }

// The browser snapshot holds the reviewer's own work: human tracks, own verification
// events and changed drafts. Loaded agent tracks stay out, they live in their files.
function serializeAll() {
    const reviewers = {};
    Object.keys(state.reviewers).forEach(function(key) {
        if (isAgentTrackPayload(reviewerEnvelopes[key])) return;
        reviewers[key] = state.reviewers[key];
    });
    const changed = {};
    Object.keys(drafts).forEach(function(pid) { if (drafts[pid] && drafts[pid].dirty) changed[pid] = drafts[pid]; });
    const verifications = {};
    Object.keys(verificationRecords).forEach(function(key) {
        if (reviewers[key] || key === state.reviewer) verifications[key] = verificationRecords[key];
    });
    return {
        schema: storageKey(LS_KEY),
        config: { reviewer: state.reviewer, reviewerSelected: !!state.reviewer, folder: folderIdentity },
        reviewers: reviewers,
        verifications: verifications,
        drafts: changed
    };
}

// Old snapshots mix actors or lack reliable draft ownership. Leave them
// untouched rather than attributing them to the last selected reviewer.
function storageKey(key) {
    if (project) return 'slrCrafter/' + project.id + '/' + key;
    return key + (trialMode ? '/trial/' : '/work/') + runActor + '/v2';
}

// All windows share one browser snapshot. The text this window last read or wrote tells its
// own changes from those of another window, so a save never puts back an older state.
let lastLocalText = null;
let localConflicts = {};       // reviewer:paper -> { theirs, before }, until one version is chosen
let unsaved = {};              // reviewer:paper -> { record } for work that only this window holds
let localProblem = '';         // why the last save in the browser failed
let writeBack = false;         // this window holds work the snapshot has lost
const STORAGE_CLEARED = 'Nicht mehr gespeichert. Der Browserspeicher wurde geleert. Bitte erneut speichern.';

// The saved record and the draft of a paper form one entry, since saving turns one into the other.
function localEntries(snapshot) {
    const entries = {};
    Object.keys(snapshot.reviewers).forEach(function(owner) {
        Object.keys(snapshot.reviewers[owner]).forEach(function(pid) {
            entries[draftKey(pid, owner)] = { record: snapshot.reviewers[owner][pid] };
        });
    });
    Object.keys(snapshot.drafts).forEach(function(key) {
        entries[key] = Object.assign({}, entries[key], { draft: snapshot.drafts[key] });
    });
    return entries;
}

function putLocalEntry(target, key, entry) {
    const owner = key.split(':', 1)[0], pid = key.slice(owner.length + 1);
    // a copy, because the snapshot shares its tracks with the state
    const track = target.reviewers[owner] = Object.assign({}, target.reviewers[owner]);
    if (entry.record) track[pid] = entry.record; else delete track[pid];
    if (entry.draft) target.drafts[key] = entry.draft; else delete target.drafts[key];
}

function sameLocal(a, b) { return JSON.stringify(a || {}) === JSON.stringify(b || {}); }

// A draft without codes, passages and reasons holds nothing that could be lost.
function holdsWork(entry) {
    const draft = entry && entry.draft;
    return !!(entry && entry.record) || !!draft && !!(draft.reason || draft.overrideReason || draft.override || draft.analysis ||
        Object.values(draft.cats || {}).some(catLevel) ||
        Object.values(draft.evidence || {}).some(function(pins) { return pins.length; }));
}

function conflictLabels() {
    const labels = Object.keys(localConflicts).map(function(key) { return paperLabel(key.slice(key.indexOf(':') + 1)); });
    return labels.slice(0, 2).join(', ') + (labels.length > 2 ? ' und ' + (labels.length - 2) + ' weitere' : '');
}

function conflictMessage() { return 'Nicht gespeichert ist ' + conflictLabels() + '. Bitte zuerst eine Fassung wählen.'; }

function recordUnsaved(p) {
    const entry = p && unsaved[draftKey(p.id)];
    return !!(entry && entry.record);
}

// Takes over what another window stored since. A paper changed in both windows stays as it is
// here and in the storage until the reviewer chooses. A removal is a version too when there was
// work to remove, and the choice names it. Returns null when nothing may be stored.
function mergeLocal() {
    const result = { codes: 0, adopted: [], restored: [], found: false, fresh: false, shared: null };
    result.codes = project ? EC.syncCodes() : 0;
    if (result.codes < 0) return null;
    if (result.codes) applyCategorySchema();
    let raw = null, stored = null, base = null;
    try {
        raw = localStorage.getItem(storageKey(LS_KEY));
        stored = parseLocal(raw || '{}');
        base = parseLocal(lastLocalText || '{}');
    } catch (e) { return result; } // an unreadable snapshot is replaced
    if (!raw) lastLocalText = null;
    // The snapshot of another working folder is replaced, never mixed in (see bindFolder).
    if (folderIdentity && stored.config.folder && stored.config.folder !== folderIdentity) return result;
    const news = raw && raw !== lastLocalText;
    // Snapshots of one storage carry the same mark. An earlier editor writes none, and a different
    // one means that the storage was cleared meanwhile, so what is missing was not removed.
    result.shared = raw && (stored.shared || base.shared);
    result.fresh = !!(news && base.shared && stored.shared && base.shared !== stored.shared);
    if (!news && !Object.keys(localConflicts).length) return result;
    const mine = localEntries(serializeAll());
    const adopt = function(key, entry) {
        putLocalEntry({ reviewers: state.reviewers, drafts: drafts }, key, entry || {});
        result.adopted.push(key);
    };
    if (news) {
        const theirs = localEntries(stored), before = localEntries(base);
        // A window still running an earlier editor stores its whole state without reading first.
        // What it lacks was not removed by a person.
        const older = base.shared && !stored.shared;
        const unread = older || result.fresh; // written without knowledge of this window's work
        Object.keys(Object.assign({}, before, theirs)).forEach(function(key) {
            if (sameLocal(theirs[key], before[key]) || result.fresh && !holdsWork(theirs[key])) return;
            const waiting = localConflicts[key];
            if (sameLocal(theirs[key], mine[key])) delete localConflicts[key];
            else if (older && holdsWork(mine[key]) && !holdsWork(theirs[key])) result.restored.push(key);
            else if (waiting || unread && holdsWork(mine[key]) || !sameLocal(mine[key], before[key])) {
                localConflicts[key] = { theirs: theirs[key] || {}, before: waiting ? waiting.before : unread ? null : before[key] || {}, file: !!waiting && waiting.file };
                result.found = true;
            } else adopt(key, theirs[key]);
        });
        Object.keys(stored.verifications).forEach(function(key) {
            adoptVerifications(key, { verifications: stored.verifications[key] });
        });
        lastLocalText = raw;
        writeBack = writeBack || result.restored.length > 0;
    }
    Object.keys(localConflicts).forEach(function(key) {
        const conflict = localConflicts[key];
        const own = holdsWork(mine[key]), other = holdsWork(conflict.theirs), removed = holdsWork(conflict.before);
        // the own changes were discarded, or this window never held work on the paper
        if (conflict.before && sameLocal(mine[key], conflict.before) || !own && !(other && removed)) adopt(key, conflict.theirs);
        else if (other || removed) return;
        else writeBack = true;
        delete localConflicts[key];
    });
    return result;
}

function resolveLocalConflict(key, keepMine) {
    if (!canEdit() || !localConflicts[key]) return false;
    if (!keepMine) putLocalEntry({ reviewers: state.reviewers, drafts: drafts }, key, localConflicts[key].theirs);
    delete localConflicts[key];
    return true;
}

// Compares this window with the storage itself, so the display never claims more than is stored.
function trackUnsaved(complete) {
    unsaved = {};
    if (complete && !Object.keys(localConflicts).length) return;
    let stored = {};
    try { stored = localEntries(parseLocal(localStorage.getItem(storageKey(LS_KEY)) || '{}')); } catch (e) { stored = {}; }
    const mine = localEntries(serializeAll());
    Object.keys(Object.assign({}, stored, mine)).forEach(function(key) {
        const here = mine[key] || {}, there = stored[key] || {};
        // outside a trial the reviewer file holds the record, whatever the browser could store
        const record = !!here.record && (trialMode || !!localConflicts[key]) && !sameLocal(here.record, there.record);
        if (record || !sameLocal(here.draft, there.draft)) unsaved[key] = { record: record };
    });
}

// Another window can redraw what the person is using here. Text not yet taken over, the cursor
// and the focus are put back into the new elements.
function keepInput(redraw) {
    const active = document.activeElement, key = focusKey(active);
    const inBanner = !!(active && active.closest && active.closest('.pt-conflict'));
    const range = active && typeof active.selectionStart === 'number' &&
        [active.selectionStart, active.selectionEnd, active.selectionDirection, active.scrollTop];
    const typed = Array.from(document.querySelectorAll('.pt-code-form [name], #pt-reviewer-key')).map(function(field) {
        return [focusKey(field), field.value];
    });
    const adding = Array.from(document.querySelectorAll('.pt-new-code[open] .pt-code-form')).map(function(form) { return form.dataset.group; });
    redraw();
    document.querySelectorAll('.pt-code-form').forEach(function(form) { if (adding.indexOf(form.dataset.group) !== -1) form.parentElement.open = true; });
    typed.forEach(function(entry) {
        const field = document.querySelector(entry[0]);
        if (field && field.value !== entry[1]) field.value = entry[1];
    });
    if (!active || active.isConnected) return;
    const again = key && document.querySelector(key);
    if (again) {
        again.focus({ preventScroll: true });
        if (range) { again.setSelectionRange(range[0], range[1], range[2]); again.scrollTop = range[3]; }
    } else if (inBanner) focusAfterChoice();
}

// The banner is gone after a choice: the next one, else the open paper in the list below it.
function focusAfterChoice() {
    const target = document.querySelector('[data-window]') || document.querySelector('.pt-nav-item.active') ||
        document.getElementById('pt-record');
    if (target) target.focus();
}

// Reads what other windows stored, writes this window's state where asked and shows the outcome.
function syncLocal(write) {
    const waiting = Object.keys(localConflicts).length, failed = localProblem, shown = JSON.stringify(unsaved);
    const fromFile = Object.values(localConflicts).some(function(c) { return c.file; });
    const result = mergeLocal();
    localProblem = result ? '' : 'Nicht gespeichert. Bitte ' + exportName() + ' exportieren.';
    // After the storage was cleared only this window still holds its work. It is not put back
    // unasked, because a person may have wanted that.
    const cleared = result && !write && (result.fresh || !lastLocalText && !failed || failed === STORAGE_CLEARED);
    if (result && !cleared && (write || writeBack || failed)) { // a failed save is retried
        try {
            const snapshot = serializeAll();
            snapshot.shared = result.shared || Date.now().toString(36) + Math.random().toString(36).slice(2);
            Object.keys(localConflicts).forEach(function(key) { putLocalEntry(snapshot, key, localConflicts[key].theirs); });
            const text = JSON.stringify(snapshot);
            localStorage.setItem(storageKey(LS_KEY), text);
            lastLocalText = text;
            writeBack = false;
        } catch (e) {
            console.warn('[PRISMA] local save failed:', e.message);
            localProblem = 'Nicht gespeichert. Der Browserspeicher ist voll oder gesperrt.' + (trialMode ? ' Bitte ' + exportName() + ' exportieren.' : '');
        }
    }
    trackUnsaved(!localProblem && !cleared);
    if (cleared && Object.keys(unsaved).length) localProblem = STORAGE_CLEARED;
    const { codes, adopted, restored, found } = result || { codes: 0, adopted: [], restored: [], found: false };
    const held = Object.keys(localConflicts).length, changed = shown !== JSON.stringify(unsaved);
    if (localProblem) { if (saveStatus.message !== localProblem) setSaveStatus('error', localProblem); }
    else if (restored.length) setSaveStatus('error', 'Ein Fenster mit einer früheren Fassung des Editors hat Bewertungen entfernt. Sie sind wieder gespeichert. Bitte das andere Fenster schließen.');
    else if ((found || failed) && held) setSaveStatus('error', conflictMessage());
    else if (waiting && !held) setSaveStatus('saved', adopted.length ? (fromFile ? 'Fassung im Browser behalten.' : 'Fassung des anderen Fensters übernommen.') : 'Deine Fassung ist gespeichert.');
    else if (failed && saveStatus.message === failed) setSaveStatus('saved', 'Wieder im Browser gespeichert.');
    const open = papers.find(function(p) { return p.id === work.pid; });
    const replaced = adopted.indexOf(draftKey(work.pid)) !== -1;
    keepInput(function() {
        if (replaced) {
            // open dialogs refer to evidence of the replaced draft
            document.querySelectorAll('dialog.pt-annotations:not(.pt-file)').forEach(function(el) { el.remove(); });
            if (open) work = draftFor(open);
        }
        // whoever saves refreshes the assessment itself
        if (codes || replaced || !write && changed) refreshAssess();
        if (codes || adopted.length || changed) refreshCorpusList();
        if (waiting || held) renderData();
    });
    return !localProblem;
}

function saveLocal() { return canEdit() && syncLocal(true); }

function validLocalRecord(record) {
    return !!(record && typeof record === 'object' && !Array.isArray(record) &&
        ['Include', 'Exclude', 'Unclear'].indexOf(record.decision) !== -1);
}

// The usable parts of a browser snapshot. Everything else in it is dropped.
function parseLocal(raw) {
    const o = JSON.parse(raw);
    const out = { shared: o.shared, config: o.config || {}, reviewers: {}, verifications: {}, drafts: {} };
    const reviewers = o.reviewers && typeof o.reviewers === 'object' ? o.reviewers : {};
    Object.keys(reviewers).forEach(function(key) {
        if (!isReviewerId(key) || !reviewers[key] || typeof reviewers[key] !== 'object') return;
        const track = {};
        Object.keys(reviewers[key]).forEach(function(pid) {
            if (validLocalRecord(reviewers[key][pid])) track[pid] = reviewers[key][pid];
        });
        out.reviewers[key] = track;
    });
    if (o.verifications && typeof o.verifications === 'object')
        Object.keys(o.verifications).forEach(function(key) {
            if (Array.isArray(o.verifications[key])) out.verifications[key] = o.verifications[key];
        });
    if (o.drafts && typeof o.drafts === 'object')
        Object.keys(o.drafts).forEach(function(key) {
            const draft = o.drafts[key];
            const owner = key.split(':', 1)[0];
            if (!isReviewerId(owner) || reservedKey(owner)) return;
            // a draft an older build seeded from an agent record carries the agent's
            // codes and is dropped, so no AI pre-assessment reaches a human session (ADR-044)
            if (draft && typeof draft === 'object' && draftKey(draft.pid, owner) === key && draft.cats && typeof draft.cats === 'object' && draft.seed !== 'agent')
                out.drafts[key] = Object.assign(emptyWork(draft.pid), draft, { dirty: true });
        });
    return out;
}

function loadLocal() {
    try {
        const raw = localStorage.getItem(storageKey(LS_KEY));
        if (!raw) return;
        const o = parseLocal(raw);
        if (o.config) {
            // Older builds silently defaulted everyone to reviewer1. Only an explicit
            // selection marker and a filename-safe key are trusted during migration.
            if (o.config.reviewerSelected && isReviewerId(o.config.reviewer) && !reservedKey(o.config.reviewer))
                state.reviewer = normalizedReviewerKey(o.config.reviewer);
            if (typeof o.config.folder === 'string') folderIdentity = o.config.folder;
        }
        state.reviewers = o.reviewers;
        Object.assign(verificationRecords, o.verifications);
        Object.assign(drafts, o.drafts);
        lastLocalText = raw;
        if (state.reviewer) saveStatus = trialMode ? {
            kind: 'ready',
            message: 'Isolierter Testlauf aus diesem Browser geladen.'
        } : {
            kind: 'dirty',
            message: 'Zwischenstand aus dem Browser geladen. Mit dem Arbeitsordner verbinden, um ihn abzugleichen.'
        };
    } catch (e) { console.warn('[PRISMA] local load failed:', e.message); }
}

let writeChain = Promise.resolve();
let writeVersion = 0;
// Returns a promise that resolves true once the file holds the current state. The paper just
// decided is named, so the message can tell it from one that waits for a choice.
function save(pid) {
    if (!canEdit()) return Promise.resolve(false);
    const localOk = saveLocal();
    if (!state.reviewer) {
        setSaveStatus('needs-reviewer', 'Kürzel festlegen, bevor gespeichert wird.');
        return Promise.resolve(false);
    }
    if (Object.keys(localConflicts).length && (localOk || !trialMode)) {
        const stored = localOk && !!pid && !unsaved[draftKey(pid)];
        setSaveStatus('error', (stored ? paperLabel(pid) + ' ist im Browser gespeichert. ' : '') + conflictMessage());
        return Promise.resolve(trialMode && stored);
    }
    if (trialMode) {
        setSaveStatus(localOk ? 'saved' : 'error', localOk
            ? (project ? 'Gespeichert.' : 'Testlauf im Browser gespeichert. Forschungsdaten bleiben unverändert.')
            : localProblem);
        renderData(document.getElementById('pt-data-inline'));
        return Promise.resolve(localOk);
    }
    const key = state.reviewer;
    if (reviewerFileErrors[key]) {
        setSaveStatus('error', 'Bestehende Datei ' + reviewerPath(key) + ' wird nicht überschrieben: ' + reviewerFileErrors[key]);
        renderData(document.getElementById('pt-data-inline'));
        return Promise.resolve(false);
    }
    if (connecting) {
        setSaveStatus('dirty', 'Der Arbeitsordner wird noch abgeglichen. Danach erneut speichern.');
        return Promise.resolve(false);
    }
    if (!screeningHandle) {
        setSaveStatus(localOk ? 'dirty' : 'error', localOk
            ? 'Nur im Browser gespeichert. Die Datei ist noch nicht aktualisiert.'
            : 'Nicht gespeichert. Der Browser-Zwischenspeicher ist voll oder gesperrt.');
        return Promise.resolve(false);
    }
    if (!localOk) setSaveStatus('error', 'Browser-Zwischenspeicher voll oder gesperrt. Die Datei wird trotzdem geschrieben.');
    // writes are serialized so rapid screening cannot overlap createWritable on one file;
    // each job keeps the handle, key and state it was queued with
    const targetHandle = screeningHandle;
    const text = reviewerFileText(key);
    const version = ++writeVersion;
    setSaveStatus('saving', 'Speichert in ' + reviewerPath(key) + ' …');
    const job = writeChain.then(function() {
        return writeReviewerFile(targetHandle, key, text);
    }).then(function() {
        reviewerRecoveryPending[key] = false;
        if (state.reviewer === key && version === writeVersion && screeningHandle === targetHandle)
            setSaveStatus('saved', 'Gespeichert in ' + reviewerPath(key) + '.');
        return true;
    }).catch(function(e) {
        // the browser now holds records the file lacks; the save action stays available
        // to write them once the cause is resolved
        reviewerRecoveryPending[key] = true;
        if (state.reviewer === key && version === writeVersion)
            setSaveStatus('error', 'Speichern fehlgeschlagen: ' + (e.message || e));
        console.warn('[PRISMA] file write failed:', e);
        renderData(document.getElementById('pt-data-inline'));
        return false;
    });
    writeChain = job;
    return job;
}

async function readReviewerText(targetHandle, key) {
    let fh;
    try { fh = await targetHandle.getFileHandle(key + '.json'); } catch (e) { return null; }
    if (!fh || typeof fh.getFile !== 'function') return null;
    const file = await fh.getFile();
    const text = await file.text();
    // a write that failed after the file was created leaves it empty; that counts as absent
    return text && text.trim() ? text : null;
}

// Re-read before every write. A file changed outside this session (a second tab, a
// git pull) is merged per paper by timestamp; a divergence that cannot be ordered
// blocks the write and offers an explicit choice instead of overwriting either side.
async function writeReviewerFile(targetHandle, key, text) {
    const current = await readReviewerText(targetHandle, key);
    if (current !== null && current !== lastDiskText[key]) {
        let obj;
        try { obj = JSON.parse(current); } catch (e) { obj = null; }
        const check = obj ? validateReviewerEnvelope(obj) : { ok: false, message: 'kein gültiges JSON' };
        if (!check.ok) {
            reviewerFileErrors[key] = 'Die Datei wurde außerhalb von PRISM verändert und ist nicht lesbar (' + check.message + ').';
            throw new Error(reviewerFileErrors[key]);
        }
        const usable = {}, held = {};
        Object.keys(obj.decisions).forEach(function(pid) {
            if (recordProblem(pid, obj.decisions[pid], obj.schema)) held[pid] = obj.decisions[pid];
            else usable[pid] = obj.decisions[pid];
        });
        const merged = mergeReviewerDecisions(normalizedReviewerDecisions(usable, key), state.reviewers[key] || {});
        if (merged.conflict) {
            reviewerFileErrors[key] = merged.conflict;
            reviewerConflicts[key] = merged.conflictDetail;
            throw new Error(merged.conflict);
        }
        state.reviewers[key] = merged.decisions;
        quarantinedRecords[key] = held;
        reviewerEnvelopes[key] = JSON.parse(JSON.stringify(obj));
        adoptVerifications(key, obj);
        adoptAgentTrack();
        text = reviewerFileText(key);
    }
    const fh = await targetHandle.getFileHandle(key + '.json', { create: true });
    const w = await fh.createWritable();
    await w.write(text);
    await w.close();
    lastDiskText[key] = text;
    return true;
}

function isGovernedRecord(record) {
    return !!(record && record.provenance && typeof record.provenance === 'object' &&
        Array.isArray(record.annotations) && record.annotations.length && record.active_annotation_id &&
        Array.isArray(record.checks) && record.lifecycle && record.lifecycle.baseline);
}

function reviewerPayload(key) {
    const loaded = reviewerEnvelopes[key];
    const payload = loaded ? JSON.parse(JSON.stringify(loaded)) : {
        schema: REVIEWER_SCHEMA, reviewer: key, actor: runActor
    };
    // the file name owns the reviewer role; a stale embedded value is corrected
    payload.reviewer = key;
    payload.updated = new Date().toISOString();
    payload.decisions = {};
    const quarantined = quarantinedRecords[key] || {};
    Object.keys(quarantined).forEach(function(paperId) {
        payload.decisions[paperId] = JSON.parse(JSON.stringify(quarantined[paperId]));
    });
    Object.keys(state.reviewers[key] || {}).forEach(function(paperId) {
        const record = JSON.parse(JSON.stringify(state.reviewers[key][paperId]));
        const paper = papers.find(function(item) { return item.id === paperId; });
        if (paper) bindRecordIdentity(record, paper);
        payload.decisions[paperId] = record;
    });
    const ids = Object.keys(payload.decisions);
    if (isReviewerSchema(payload.schema, 4))
        payload.schema = ids.length && ids.every(function(id) { return isGovernedRecord(payload.decisions[id]); })
            ? GOVERNED_SCHEMA : REVIEWER_SCHEMA;
    const verifications = verificationRecords[key];
    if (Array.isArray(verifications) && verifications.length) {
        payload.verification_schema = VERIFICATION_SCHEMA;
        payload.verifications = JSON.parse(JSON.stringify(verifications));
    }
    return payload;
}

// Deterministic on-disk form: decisions are sorted by paper id. The in-memory shape
// is untouched; only the serialized file is ordered.
function sortedDecisions(d) {
    const out = {};
    Object.keys(d || {}).sort().forEach(function(k) { out[k] = d[k]; });
    return out;
}
function reviewerFileText(key) {
    const pl = reviewerPayload(key);
    pl.decisions = sortedDecisions(pl.decisions);
    return JSON.stringify(pl, null, 2);
}

function normalizedReviewerKey(key) {
    const normalized = String(key || '').trim().toLowerCase();
    return REVIEWER_KEY_PATTERN.test(normalized) ? normalized : null;
}

function isReviewerId(key) { return normalizedReviewerKey(key) !== null; }

function reservedKey(key) {
    const normalized = normalizedReviewerKey(key);
    if (!normalized) return false;
    if (RESERVED_KEYS.indexOf(normalized) !== -1) return true;
    // a human key must never address an agent track file
    if (runActor === 'human' && SERVED_AGENT_TRACKS.indexOf(normalized) !== -1) return true;
    if (runActor === 'human' && isAgentTrackPayload(reviewerEnvelopes[normalized])) return true;
    return agentTrack.reviewer === normalized && runActor === 'human';
}

function reviewerPath(key) {
    if (!key) return 'Kürzel festlegen';
    if (trialMode) return 'isolierter Testlauf/' + key + '.json';
    return (localServer ? localServer.name + '/' : '') + 'docs/data/screening/' + key + '.json';
}

// The target path already names docs/data/screening; beside it only the clone or the
// picked folder itself identifies where the file is written.
function folderNameLabel() {
    if (!screeningHandle) return '';
    if (connectScope === 'root') return dirHandle && dirHandle.name ? dirHandle.name : '';
    return selectedFolderLabel();
}

function selectedFolderLabel() {
    if (!screeningHandle) return 'nicht verbunden';
    if (connectScope === 'root') return (dirHandle && dirHandle.name ? dirHandle.name + '/' : '') + 'docs/data/screening';
    return (dirHandle && dirHandle.name) || 'gewählter Screening-Ordner';
}

function setSaveStatus(kind, message) {
    saveStatus = { kind: kind, message: message };
    const status = document.getElementById('pt-save-status');
    if (status) {
        status.className = 'pt-save-status pt-save-' + kind;
        status.textContent = message;
        status.hidden = !saveStatusShown(kind);
    }
    if (kind === 'error' || kind === 'saved') announce(message);
}

function selectReviewer(key) {
    if (!canEdit()) return false;
    const normalized = normalizedReviewerKey(key);
    if (!normalized || reservedKey(normalized)) return false;
    state.reviewer = normalized;
    if (!state.reviewers[normalized]) state.reviewers[normalized] = {};
    saveLocal();
    announceEditing();
    const fileError = reviewerFileErrors[normalized];
    const recovery = reviewerRecoveryPending[normalized];
    setSaveStatus(fileError ? 'error' : (recovery ? 'dirty' : (trialMode ? 'ready' : (screeningHandle ? 'ready' : 'local'))), fileError
        ? 'Bestehende Datei ' + reviewerPath(normalized) + ' wird nicht verändert: ' + fileError
        : (recovery
            ? 'Neuere Browser-Änderungen wurden wiederhergestellt. Mit „Speichern“ in die Datei schreiben.'
        : (trialMode
            ? 'Isolierter Testlauf bereit. Ergebnisse bleiben in diesem Browser-Ursprung.'
            : (screeningHandle
                ? 'Bereit: ' + reviewerPath(normalized) + ' ist verbunden.'
                : (localServer ? 'Projektordner wird verbunden.' : 'Arbeitsordner wählen.')))));
    return true;
}

function normalizedReviewerDecisions(decisions, key) {
    const copy = JSON.parse(JSON.stringify(decisions || {}));
    Object.keys(copy).forEach(function(pid) {
        if (copy[pid] && typeof copy[pid] === 'object') copy[pid].reviewer = key;
    });
    return copy;
}

// A paper named in a message: its short title, the identifier only for a paper the
// corpus does not know.
function paperLabel(pid) {
    const paper = papers.find(function(p) { return p.id === pid; });
    if (!paper || !paper.title) return 'Paper ' + pid;
    const title = paper.title.length > 60 ? paper.title.slice(0, 57).replace(/\s+\S*$/, '') + ' …' : paper.title;
    return '„' + title + '“';
}

function recordTimestamp(record) {
    const value = Date.parse(record && record.ts);
    return Number.isFinite(value) ? value : null;
}

// The repository file and the browser recovery copy can diverge after a failed
// physical write. Merge by paper and keep the newer timestamp. A same-paper
// conflict without comparable timestamps is blocked instead of guessed; the detail
// lets the reviewer choose one side explicitly (resolveReviewerConflict).
function mergeReviewerDecisions(fileDecisions, localDecisions) {
    const disk = JSON.parse(JSON.stringify(fileDecisions || {}));
    const local = JSON.parse(JSON.stringify(localDecisions || {}));
    const merged = disk;
    let recovered = false;
    let conflict = null;
    let conflictDetail = null;
    Object.keys(local).forEach(function(pid) {
        if (!disk[pid]) {
            merged[pid] = local[pid];
            recovered = true;
            return;
        }
        if (JSON.stringify(disk[pid]) === JSON.stringify(local[pid])) return;
        const diskTs = recordTimestamp(disk[pid]);
        const localTs = recordTimestamp(local[pid]);
        if (diskTs !== null && localTs !== null && diskTs !== localTs) {
            if (localTs > diskTs) { merged[pid] = local[pid]; recovered = true; }
            return;
        }
        // Keep the browser recovery in memory while the conflicting file remains
        // untouched on disk. The blocking error prevents either version overwriting
        // the other until the reviewer chooses one side.
        conflictDetail = { pid: pid, disk: disk[pid], local: local[pid] };
        merged[pid] = local[pid];
        conflict = 'Browser- und Dateistand widersprechen sich bei ' + paperLabel(pid) +
            (diskTs !== null && localTs !== null
                ? ' trotz identischem Zeitstempel.'
                : ' ohne vergleichbare Zeitstempel.');
    });
    return { decisions: merged, recovered: recovered, conflict: conflict, conflictDetail: conflictDetail };
}

// The reviewer resolves a blocked same-paper divergence by keeping either the file or
// the browser version. The other version is dropped deliberately, never by a guess.
function resolveReviewerConflict(key, keep) {
    const detail = reviewerConflicts[key];
    if (!canEdit() || !detail || (keep !== 'disk' && keep !== 'local')) return false;
    if (!state.reviewers[key]) state.reviewers[key] = {};
    state.reviewers[key][detail.pid] = JSON.parse(JSON.stringify(keep === 'disk' ? detail.disk : detail.local));
    delete reviewerConflicts[key];
    delete reviewerFileErrors[key];
    reviewerRecoveryPending[key] = keep === 'local';
    saveLocal();
    setSaveStatus(keep === 'disk' ? 'ready' : 'dirty', keep === 'disk'
        ? 'Dateistand übernommen.'
        : 'Browserstand übernommen. Mit „Speichern“ in die Datei schreiben.');
    return true;
}

// Backup imports always target the explicitly selected reviewer. The file name and an
// outdated embedded reviewer value therefore cannot overwrite the other reviewer's track.
function importReviewerPayload(obj, target, overwrite) {
    if (!canEdit()) return { ok: false, reason: 'read-only' };
    if (!isReviewerId(target)) return { ok: false, reason: 'reviewer-required' };
    if (!obj || typeof obj !== 'object' || !obj.decisions || typeof obj.decisions !== 'object')
        return { ok: false, reason: 'invalid' };
    if (!overwrite && Object.keys(state.reviewers[target] || {}).length)
        return { ok: false, reason: 'occupied' };
    state.reviewers[target] = normalizedReviewerDecisions(obj.decisions, target);
    reviewerEnvelopes[target] = JSON.parse(JSON.stringify(obj));
    adoptVerifications(target, obj);
    adoptAgentTrack();
    save();
    return { ok: true, reviewer: target, count: Object.keys(obj.decisions).length };
}

// --- IndexedDB: persist the directory handle so reconnect is one click ---
function idb() {
    return new Promise(function(res, rej) {
        let r = indexedDB.open(FORMAT, 1);
        r.onupgradeneeded = function() { r.result.createObjectStore('handles'); };
        r.onsuccess = function() { res(r.result); };
        r.onerror = function() { rej(r.error); };
    });
}
function idbSet(k, v) {
    return idb().then(function(db) { return new Promise(function(res, rej) {
        let t = db.transaction('handles', 'readwrite'); t.objectStore('handles').put(v, k);
        t.oncomplete = function() { res(); }; t.onerror = function() { rej(t.error); };
    }); });
}
function idbGet(k) {
    return idb().then(function(db) { return new Promise(function(res, rej) {
        let t = db.transaction('handles', 'readonly'); const rq = t.objectStore('handles').get(k);
        rq.onsuccess = function() { res(rq.result); }; rq.onerror = function() { rej(rq.error); };
    }); });
}

// The picker may be pointed at the repo root of the local clone; the reviewer folder is
// then resolved as docs/data/screening below it, which is one step for the reviewer and
// keeps the connection target stable. A picked folder without a docs child is treated as
// the reviewer folder itself, which is the pre-existing behaviour.
async function resolveScopes(picked) {
    if (!canEdit()) throw new Error('Zum Verbinden zuerst Bearbeiten aktivieren.');
    // drop the previous connection first: a failed resolution must not leave writes
    // pointing at the folder of an earlier session
    screeningHandle = null;
    connectScope = 'screening';
    let docs = null;
    try { docs = await picked.getDirectoryHandle('docs'); } catch (e) { docs = null; }
    if (docs) {
        // the two levels are created when absent, so a clone that has never been screened
        // in connects as readily as one that has
        const data = await docs.getDirectoryHandle('data', { create: true });
        screeningHandle = await data.getDirectoryHandle('screening', { create: true });
        connectScope = 'root';
    } else {
        screeningHandle = picked;
    }
}

// The browser snapshot and the in-memory tracks belong to one working folder. Another
// folder starts clean, so records of one clone never reach the file of another.
async function bindFolder(handle) {
    let other = false;
    if (dirHandle && dirHandle !== handle && typeof handle.isSameEntry === 'function') {
        try { other = !(await handle.isSameEntry(dirHandle)); } catch (e) { other = true; }
    } else if (!dirHandle && folderIdentity && handle && handle.name && folderIdentity !== handle.name) {
        other = true;
    }
    if (other) {
        state.reviewers = {};
        [reviewerEnvelopes, quarantinedRecords, lastDiskText, verificationRecords, drafts].forEach(function(map) {
            Object.keys(map).forEach(function(key) { delete map[key]; });
        });
        reviewerFileErrors = {};
        reviewerConflicts = {};
        localConflicts = {};
        unsaved = {};
        reviewerRecoveryPending = {};
        agentTrack = { reviewer: null, records: {} };
        work = emptyWork(null);
    }
    folderIdentity = handle && handle.name ? handle.name : null;
    return other;
}

async function connectHandle(handle) {
    connecting = true;
    try {
        await bindFolder(handle);
        dirHandle = handle;
        await resolveScopes(handle);
        await loadAllReviewers();
    } finally {
        connecting = false;
    }
    setConnectedSaveStatus();
    renderData(document.getElementById('pt-data-inline'));
    renderScreening();
}

function setConnectedSaveStatus() {
    const fileError = state.reviewer && reviewerFileErrors[state.reviewer];
    if (fileError) {
        setSaveStatus('error', 'Bestehende Datei ' + reviewerPath(state.reviewer) +
            ' wird nicht verändert: ' + fileError);
        return;
    }
    if (state.reviewer && reviewerRecoveryPending[state.reviewer]) {
        setSaveStatus('dirty', 'Neuere Browser-Änderungen wurden wiederhergestellt. Mit „Speichern“ in ' +
            reviewerPath(state.reviewer) + ' schreiben.');
        return;
    }
    setSaveStatus(state.reviewer ? 'ready' : 'needs-reviewer', state.reviewer
        ? 'Arbeitsordner verbunden.'
        : 'Arbeitsordner verbunden. Kürzel festlegen.');
}

async function connectRepo() {
    if (!canEdit()) return;
    if (!fsSupported()) { setSaveStatus('error', 'Lokales Speichern braucht einen Chromium-basierten Browser.'); return; }
    try {
        const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
        if (!canEdit()) return;
        await idbSet('dir', handle);
        storedHandleAvailable = true;
        await connectHandle(handle);
    } catch (e) {
        if (e.name !== 'AbortError') {
            console.warn('[PRISMA] connect failed:', e);
            setSaveStatus('error', 'Verbindung fehlgeschlagen: ' + (e.message || e.name) + '. Browser-Zwischenstand bleibt erhalten.');
            renderData(document.getElementById('pt-data-inline'));
        }
    }
}

async function reconnectRepo() {
    if (!canEdit() || !fsSupported()) return;
    try {
        const handle = await idbGet('dir');
        if (!canEdit()) return;
        if (!handle) { storedHandleAvailable = false; renderData(document.getElementById('pt-data-inline')); return; }
        storedHandleAvailable = true;
        const perm = await handle.requestPermission({ mode: 'readwrite' });
        if (!canEdit()) return;
        if (perm !== 'granted') {
            setSaveStatus('error', 'Schreibrecht nicht erteilt. Browser-Zwischenstand bleibt erhalten.');
            renderData(document.getElementById('pt-data-inline'));
            return;
        }
        await connectHandle(handle);
    } catch (e) {
        console.warn('[PRISMA] reconnect failed:', e);
        setSaveStatus('error', 'Erneutes Verbinden fehlgeschlagen: ' + (e.message || e.name) + '.');
        renderData(document.getElementById('pt-data-inline'));
    }
}

async function restoreRepoConnection() {
    if (!canEdit()) return;
    if (localServer) return connectLocalServer();
    if (!fsSupported()) return;
    try {
        const handle = await idbGet('dir');
        if (!handle || !canEdit()) return;
        storedHandleAvailable = true;
        const permission = handle.queryPermission ? await handle.queryPermission({ mode: 'readwrite' }) : 'prompt';
        if (!canEdit()) return;
        if (permission !== 'granted') {
            setSaveStatus('local', 'Arbeitsordner einmal freigeben.');
            renderData(document.getElementById('pt-data-inline'));
            return;
        }
        await connectHandle(handle);
    } catch (e) {
        console.warn('[PRISMA] saved folder restore failed:', e);
        setSaveStatus('error', 'Gespeicherter Arbeitsordner konnte nicht verbunden werden.');
        renderData(document.getElementById('pt-data-inline'));
    }
}

// One record of a reviewer file that cannot be used: an unknown paper, an invalid
// decision value, or a human record bound to a different Work-Version than the corpus.
function recordProblem(id, record, schema) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return 'kein Record-Objekt';
    if (papers.length && !papers.some(function(p) { return p.id === id; })) return 'unbekannte Paper-ID';
    if (['Include', 'Exclude', 'Unclear'].indexOf(record.decision) === -1) return 'ungültige Decision';
    if (record.reason !== undefined && record.reason !== null && typeof record.reason !== 'string') return 'ungültiger Ausschlussgrund';
    if (record.reason && EXCLUSION_REASONS.length && EXCLUSION_REASONS.indexOf(record.reason) === -1) return 'unbekannter Ausschlussgrund';
    const paper = papers.find(function(item) { return item.id === id; });
    if (schema === REVIEWER_SCHEMA && paperIdentityReady(paper) && (!record.work_id || !record.version_id || !record.version_type))
        return 'Werk- oder Fassungsbindung fehlt';
    // agent tracks carry legacy Work aliases; only PRISM's own human captures are held
    // to the exact binding of the current corpus
    if (paper && record.actor !== 'agent' && (schema === REVIEWER_SCHEMA || schema === GOVERNED_SCHEMA) &&
            record.work_id && record.version_id && paper.work_id && paper.version_id &&
            (record.work_id !== paper.work_id || record.version_id !== paper.version_id))
        return 'Werk- oder Fassungsbindung weicht vom Korpus ab';
    return null;
}

async function loadAllReviewers() {
    if (!canEdit() || !screeningHandle) return;
    const found = {};
    const errors = {};
    const conflicts = {};
    const recoveries = {};
    const texts = {};
    for await (const entry of screeningHandle.values()) {
        if (entry.kind !== 'file' || !/\.json$/.test(entry.name)) continue;
        const fileKey = entry.name.replace(/\.json$/, '');
        const key = normalizedReviewerKey(fileKey);
        if (!key || key === ASSIGNMENT_KEY) continue;
        if (key !== fileKey) {
            errors[key] = 'Der Dateiname muss in kanonischer Kleinschreibung vorliegen.';
            continue;
        }
        try {
            const f = await entry.getFile();
            const text = await f.text();
            if (!text.trim()) continue; // an interrupted first write leaves an empty file
            const obj = JSON.parse(text);
            const check = validateReviewerEnvelope(obj);
            if (!check.ok) throw new Error(check.message);
            if (key === state.reviewer && runActor === 'human' && isAgentTrackPayload(obj))
                throw new Error('Das Kürzel gehört zu einer Agentenspur.');
            // Single unusable records are kept verbatim for the next write but not
            // loaded, so one damaged record cannot lock the whole file.
            const usable = {};
            const held = {};
            Object.keys(obj.decisions).forEach(function(pid) {
                if (recordProblem(pid, obj.decisions[pid], obj.schema)) held[pid] = obj.decisions[pid];
                else usable[pid] = obj.decisions[pid];
            });
            quarantinedRecords[key] = held;
            // The canonical filename owns the reviewer role. This repairs the
            // historical case where reviewer2.json still embedded reviewer1 and
            // prevents the two files from collapsing into one in-memory track.
            const disk = normalizedReviewerDecisions(usable, key);
            const local = normalizedReviewerDecisions(state.reviewers[key] || {}, key);
            const merged = mergeReviewerDecisions(disk, local);
            found[key] = merged.decisions;
            reviewerEnvelopes[key] = JSON.parse(JSON.stringify(obj));
            texts[key] = text;
            if (adoptVerifications(key, obj)) recoveries[key] = true;
            if (merged.recovered) recoveries[key] = true;
            if (merged.conflict) { errors[key] = merged.conflict; conflicts[key] = merged.conflictDetail; }
        } catch (e) {
            // a parse error is what a reviewer meets after a Git conflict; the parser's
            // own wording names a character position nobody can act on
            errors[key] = e instanceof SyntaxError
                ? 'Die Datei ist beschädigt, etwa durch einen Git-Konflikt. Bitte der Projektleitung melden, deine Bewertungen bleiben im Browser erhalten'
                : (e && e.message ? e.message : String(e));
            console.warn('[PRISMA] could not read', entry.name, e);
        }
    }
    if (!canEdit()) return;
    // records that only the browser holds for a key whose file does not exist yet, as after
    // a first save that failed, are pending like a recovery, so the save action offers them
    Object.keys(state.reviewers).forEach(function(k) {
        if (found[k] || errors[k] || !isReviewerId(k) || reservedKey(k)) return;
        if (Object.keys(state.reviewers[k] || {}).length) recoveries[k] = true;
    });
    reviewerFileErrors = errors;
    reviewerConflicts = conflicts;
    reviewerRecoveryPending = recoveries;
    Object.keys(texts).forEach(function(k) { lastDiskText[k] = texts[k]; });
    // Apply resolved records. On a blocked conflict, the file stays untouched on disk
    // while the browser recovery remains in memory and localStorage.
    Object.keys(found).forEach(function(k) { state.reviewers[k] = found[k]; });
    adoptAgentTrack();
    saveLocal();
}

// --- productive agent track and its expert verification layer ---

// The operative criterion is the record state, not the envelope label: the agent
// track is the connected file whose decisions were carried to ai-agent-reviewed.
function isAgentTrackPayload(obj) {
    if (!obj || obj.actor !== 'agent' || !obj.decisions || typeof obj.decisions !== 'object') return false;
    return Object.keys(obj.decisions).some(function(id) {
        const record = obj.decisions[id];
        return !!(record && record.lifecycle && record.lifecycle.state === 'ai-agent-reviewed');
    });
}

// Union by event id: an event recorded in the browser but not yet written to the file
// survives the connection and marks the track for recovery. Returns that marker.
function adoptVerifications(key, payload) {
    const disk = payload && Array.isArray(payload.verifications) ? payload.verifications : [];
    const local = Array.isArray(verificationRecords[key]) ? verificationRecords[key] : [];
    const seen = {};
    const out = [];
    let localOnly = false;
    disk.concat(local).forEach(function(entry, index) {
        const id = entry && entry.event && entry.event.event_id;
        if (!id || seen[id]) return;
        seen[id] = true;
        if (index >= disk.length) localOnly = true;
        out.push(JSON.parse(JSON.stringify(entry)));
    });
    verificationRecords[key] = out;
    return localOnly;
}

function adoptAgentTrack() {
    let chosen = null;
    Object.keys(reviewerEnvelopes).sort().forEach(function(key) {
        if (!isAgentTrackPayload(reviewerEnvelopes[key])) return;
        if (!chosen || String(reviewerEnvelopes[key].updated || '') > String(reviewerEnvelopes[chosen].updated || ''))
            chosen = key;
    });
    const source = chosen ? reviewerEnvelopes[chosen] : servedAgentEnvelope;
    agentTrack = source
        ? { reviewer: chosen || normalizedReviewerKey(source.reviewer), records: JSON.parse(JSON.stringify(source.decisions || {})) }
        : { reviewer: null, records: {} };
    projectExpertVerifications();
}

// The served agent track is read for comparison and diagnostics only; human sessions
// never display it (ADR-044). It is validated like a file and never written.
function loadServedAgentTracks() {
    if (runActor !== 'human' || trialMode || acceptanceMode || typeof fetch !== 'function') return Promise.resolve(null);
    return Promise.all(SERVED_AGENT_TRACKS.map(function(key) {
        return fetch('data/screening/' + key + '.json')
            .then(function(r) { return r.ok ? r.json() : null; })
            .catch(function() { return null; });
    })).then(function(payloads) {
        const usable = payloads.filter(function(obj) {
            return obj && validateReviewerEnvelope(obj).ok && isAgentTrackPayload(obj);
        });
        servedAgentEnvelope = usable.length ? usable[0] : null;
        if (servedAgentEnvelope) {
            const decisions = {};
            Object.keys(servedAgentEnvelope.decisions).forEach(function(pid) {
                if (!recordProblem(pid, servedAgentEnvelope.decisions[pid], servedAgentEnvelope.schema))
                    decisions[pid] = servedAgentEnvelope.decisions[pid];
            });
            servedAgentEnvelope = Object.assign({}, servedAgentEnvelope, { decisions: decisions });
        }
        adoptAgentTrack();
        return servedAgentEnvelope;
    });
}

// The assignment file is optional: a missing or malformed file leaves the feature out.
// Only entries naming a declared reviewer are kept.
function normalizeAssignment(obj) {
    if (!obj || obj.schema !== ASSIGNMENT_SCHEMA || !Array.isArray(obj.reviewers) ||
            !obj.assignments || typeof obj.assignments !== 'object' || Array.isArray(obj.assignments)) return null;
    const reviewers = [];
    obj.reviewers.forEach(function(r) {
        const key = r && normalizedReviewerKey(r.key);
        if (key && key === r.key && !reviewers.some(function(x) { return x.key === key; }))
            reviewers.push({ key: key, label: String(r.label || key) });
    });
    if (!reviewers.length) return null;
    const byPaper = {};
    Object.keys(obj.assignments).forEach(function(pid) {
        if (reviewers.some(function(r) { return r.key === obj.assignments[pid]; })) byPaper[pid] = obj.assignments[pid];
    });
    return { reviewers: reviewers, byPaper: byPaper };
}

function loadAssignment() {
    if (acceptanceMode || typeof fetch !== 'function') return Promise.resolve(null);
    return fetch('data/screening/' + ASSIGNMENT_KEY + '.json')
        .then(function(r) { return r.ok ? r.json() : null; })
        .catch(function() { return null; })
        .then(function(obj) { assignment = normalizeAssignment(obj); return assignment; });
}

// Read-only view of the other human reviewers' saved records, independent of the selected
// Kürzel and of the mode. The reviewers are those declared in assignment.json; their files
// are read as served, never merged into state.reviewers and never written. Agent tracks
// stay out (ADR-044), and a record counts only with a valid decision.
function loadPeerTracks() {
    peerTracks = {};
    if (acceptanceMode || trialMode || runActor !== 'human' || !assignment || typeof fetch !== 'function')
        return Promise.resolve(peerTracks);
    return Promise.all(assignment.reviewers.map(function(r) {
        return fetch('data/screening/' + r.key + '.json', { cache: 'no-store' })
            .then(function(res) { return res.ok ? res.json() : null; })
            .catch(function() { return null; })
            .then(function(obj) {
                if (!obj || !validateReviewerEnvelope(obj).ok || obj.actor === 'agent' || isAgentTrackPayload(obj)) return;
                const records = {};
                Object.keys(obj.decisions).forEach(function(pid) {
                    if (validLocalRecord(obj.decisions[pid])) records[pid] = obj.decisions[pid];
                });
                peerTracks[r.key] = { label: r.label, records: records };
            });
    })).then(function() { return peerTracks; });
}

// A portable project has no server. Its other assessments come from the project file or from an
// export the person opens. They are read-only, stay in memory and never enter the own work.
// Codes are matched by their label, since each browser numbers its added codes itself. A code
// that is missing here keeps its label and gets a key of its own.
// A category the other person never had is no answer of theirs, so it is kept apart from a no.
function addPeerReview(label, decisions, codes) {
    const keys = {}, own = [], source = [label, decisions, codes];
    codes.forEach(function(code) {
        const known = ALL_CATS.find(function(c) { return CAT_LABELS[c].toLowerCase() === code.label.toLowerCase(); });
        keys[code.key] = known || 'other_' + code.key;
        if (!known) own.push({ key: keys[code.key], label: code.label, color: code.color });
    });
    const renamed = function(map) {
        return Object.fromEntries(Object.entries(map || {}).filter(function(entry) { return Object.hasOwn(keys, entry[0]); })
            .map(function(entry) { return [keys[entry[0]], entry[1]]; }));
    };
    const records = {};
    papers.forEach(function(p) {
        const r = Object.hasOwn(decisions, p.id) && decisions[p.id];
        if (!validLocalRecord(r) || r.version_id !== p.version_id || r.work_id !== p.work_id) return;
        records[p.id] = Object.assign({}, r, { categories: renamed(r.categories), evidence: renamed(r.evidence) });
    });
    const count = Object.keys(records).length;
    if (!count) return 0;
    const same = Object.keys(peerTracks).find(function(key) { return peerTracks[key].label.toLowerCase() === label.toLowerCase(); });
    peerTracks[same || 'review' + (Object.keys(peerTracks).length + 1)] = { label: label, records: records, codes: own, known: Object.values(keys), source: source };
    return count;
}

// A category added here later can be one that a loaded file already uses.
function rematchPeers() {
    if (project) Object.values(peerTracks).forEach(function(peer) { addPeerReview.apply(null, peer.source); });
}

// The level a judgement gives a category, or null when its author did not have that category.
function judgedLevel(record, c, peer) {
    return peer && peer.known && peer.known.indexOf(c) === -1 ? null : catLevel((record.categories || {})[c]);
}

function levelsDiffer(levels) {
    const given = levels.filter(function(l) { return l !== null; });
    return given.some(function(l) { return l !== given[0]; });
}

function peerCodeLabel(key, c) {
    const code = CAT_LABELS[c] ? null : (peerTracks[key].codes || []).find(function(x) { return x.key === c; });
    return code ? code.label : CAT_LABELS[c] || c;
}

// The file can come from another person, so its shape is checked before anything is shown.
function soundExport(data) {
    const review = data && data.review, codes = data && data.codebook && data.codebook.categories;
    const object = function(x) { return !!x && typeof x === 'object' && !Array.isArray(x); };
    if (!object(review) || data.project !== project.id || !object(review.decisions) || review.actor === 'agent' ||
            !Array.isArray(codes) || codes.length > 500 || codes.some(function(c) {
                return !object(c) || !/^[a-zA-Z0-9_-]+$/.test(c.key) || typeof c.label !== 'string' || !/^#[a-f0-9]{6}$/i.test(c.color);
            })) return false;
    const drafted = data.drafts === undefined ? {} : data.drafts;
    if (!object(drafted)) return false;
    const text = function(x) { return x === undefined || x === null || typeof x === 'string'; };
    const flag = function(x) { return x === undefined || x === null || typeof x === 'boolean'; };
    return Object.values(review.decisions).concat(Object.values(drafted)).every(function(r) {
        return object(r) && flag(r.override) && [r.reason, r.override_reason, r.overrideReason, r.ts].every(text) &&
            object(r.evidence_basis || {}) && object(r.expertBasis || {}) && object(r.categories || r.cats) && object(r.evidence || {}) && Object.values(r.evidence || {}).every(function(pins) {
            return Array.isArray(pins) && pins.length <= 1000 && pins.every(function(ev) {
                return object(ev) && isPaperEvidence(ev) && typeof ev.snippet === 'string' && ev.snippet.length <= 1000 && text(ev.term) && text(ev.ts);
            });
        });
    });
}

function personName(value) { return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 60) : ''; }

// The name a person gives themself on the standalone page. It labels the file and the column
// others see. Nobody checks it, so it decides nothing without a question.
function ownName(value) {
    const key = storageKey('name');
    try {
        if (value) localStorage.setItem(key, value);
        return personName(localStorage.getItem(key));
    } catch (e) { return value || ''; }
}

// Added categories are matched by label within their group, since each browser numbers them
// itself. Returns the keys used here, or the problem that keeps the file from being loaded.
function ownCodeKeys(codebook) {
    const groups = codebook.groups && typeof codebook.groups === 'object' ? codebook.groups : {};
    const keys = {}, missing = [];
    const misfit = codebook.categories.find(function(code) {
        const group = Object.keys(groups).find(function(key) { return Array.isArray(groups[key]) && groups[key].indexOf(code.key) !== -1; });
        const here = CAT_GROUPS.find(function(g) { return g.key === group; });
        if (!here) return true;
        const same = function(c) { return CAT_LABELS[c].toLowerCase() === code.label.toLowerCase(); };
        const known = here.cats.find(same);
        if (known) { keys[code.key] = known; return false; }
        const twice = missing.some(function(m) { return m.label.toLowerCase() === code.label.toLowerCase(); });
        missing.push({ key: code.key, label: code.label, group: group });
        return !/^user_\d+$/.test(code.key) || twice || ALL_CATS.some(same) || code.label.trim() !== code.label || !code.label || code.label.length > 55;
    });
    if (misfit) return { problem: 'Die Kategorie „' + misfit.label.slice(0, 55) + '“ aus der Datei passt nicht zu den Kategorien hier' +
        (ALL_CATS.some(function(c) { return CAT_LABELS[c].toLowerCase() === misfit.label.toLowerCase(); }) ? ', weil es sie schon in einer anderen Gruppe gibt' : '') + '. Nichts wurde geladen.' };
    for (const code of missing) {
        const problem = EC.addCode(code.label, code.group);
        applyCategorySchema();
        if (problem) return { problem: problem };
        keys[code.key] = ALL_CATS.find(function(c) { return CAT_LABELS[c] === code.label; });
    }
    return { keys: keys };
}

// The same judgement made twice differs in its times only.
function sameJudgement(a, b) {
    const plain = function(entry) { return JSON.stringify(entry || {}, function(name, value) {
        if (['ts', 'modified_at', 'dirty', 'reviewer'].indexOf(name) !== -1 || value === null || value === false) return undefined;
        return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(function(x, y) { return x[0] < y[0] ? -1 : 1; })) : value;
    }); };
    return plain(a) === plain(b);
}

// Continues the own work from an export. An article assessed only in the file is taken over, one
// assessed only here stays, and where both differ the reviewer chooses as between two windows.
// The browser keeps its version until then. Returns a message and whether anything was loaded.
function restoreOwnExport(data) {
    if (Object.keys(localConflicts).length) return { ok: false, message: conflictMessage() };
    if (!saveLocal()) return { ok: false, message: localProblem };
    const { keys, problem } = ownCodeKeys(data.codebook);
    if (problem) return { ok: false, message: problem };
    const renamed = function(map) {
        return Object.fromEntries(Object.entries(map || {}).filter(function(entry) { return Object.hasOwn(keys, entry[0]); })
            .map(function(entry) { return [keys[entry[0]], entry[1]]; }));
    };
    const versions = new Map((Array.isArray(data.sources) ? data.sources : []).map(function(s) { return [s && s.id, s && s.version_id]; }));
    const track = {}, open = {};
    // work on an earlier text can also stand under an article that is gone here
    const ids = Object.keys(data.review.decisions).concat(Object.keys(data.drafts || {}).map(function(key) { return key.slice(key.indexOf(':') + 1); }));
    let outdated = new Set(ids.filter(function(id) { return !papers.some(function(p) { return p.id === id; }); })).size;
    papers.forEach(function(p) {
        const record = Object.hasOwn(data.review.decisions, p.id) && data.review.decisions[p.id];
        const draft = (data.drafts || {})[data.review.reviewer + ':' + p.id];
        if (record && record.version_id === p.version_id && record.work_id === p.work_id)
            track[p.id] = Object.assign({}, record, { reviewer: state.reviewer, categories: renamed(record.categories), evidence: renamed(record.evidence) }, record.evidence_basis ? { evidence_basis: renamed(record.evidence_basis) } : {});
        if (record && !track[p.id] || draft && versions.get(p.id) !== p.version_id) outdated++;
        if (draft && draft.cats && versions.get(p.id) === p.version_id)
            open[draftKey(p.id)] = Object.assign({}, draft, { pid: p.id, cats: renamed(draft.cats), evidence: renamed(draft.evidence) }, draft.expertBasis ? { expertBasis: renamed(draft.expertBasis) } : {});
    });
    const left = outdated ? ' Nicht geladen: ' + outdated + (outdated === 1 ? ' Artikel, dessen Text hier ein anderer ist.' : ' Artikel, deren Text hier ein anderer ist.') : '';
    const parsed = function(snapshot) { return localEntries(parseLocal(JSON.stringify(snapshot))); };
    const theirs = parsed({ reviewers: { [state.reviewer]: track }, drafts: open }), mine = parsed(serializeAll());
    let count = 0, equal = 0;
    Object.keys(theirs).forEach(function(key) {
        if (!holdsWork(theirs[key])) return;
        if (sameJudgement(theirs[key], mine[key])) { equal++; return; }
        if (holdsWork(mine[key])) localConflicts[key] = { theirs: mine[key], before: null, file: true };
        else count++;
        putLocalEntry({ reviewers: state.reviewers, drafts: drafts }, key, theirs[key]);
    });
    const waiting = Object.keys(localConflicts).length;
    if (!count && !waiting) return { ok: equal > 0, message: (equal ? 'Alles aus der Datei ist hier schon vorhanden.'
        : 'Die Datei enthält keine Bewertung zu diesen Textfassungen.') + left };
    const paper = papers.find(function(p) { return p.id === work.pid; });
    if (paper) work = draftFor(paper);
    const stored = saveLocal();
    return { ok: stored && !waiting, message: !stored ? localProblem :
        (count ? count + (count === 1 ? ' Bewertung' : ' Bewertungen') + ' als eigene Arbeit geladen. ' : '') + (waiting ? conflictMessage() : '') + left };
}

function exportDialog() {
    const dialog = annotationDialog('Bewertungen exportieren'), form = document.createElement('form');
    dialog.classList.add('pt-file');
    form.className = 'pt-name-form';
    form.innerHTML = '<label for="pt-own-name">Dein Name</label><input id="pt-own-name" maxlength="60" required autocomplete="name" aria-describedby="pt-own-name-use">' +
        '<p id="pt-own-name-use">Er steht im Dateinamen und bei anderen über deiner Bewertung. Mit der Datei kannst du auch auf einem anderen Rechner weiterarbeiten.</p><button class="pt-save-btn">Exportieren</button>';
    const input = form.elements[0];
    input.value = ownName();
    input.autofocus = true;
    input.oninput = function() { input.setCustomValidity(''); };
    form.onsubmit = function(e) {
        e.preventDefault();
        const name = personName(input.value), file = name.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
        if (!file) { input.setCustomValidity('Bitte einen Namen eingeben.'); input.reportValidity(); return; }
        ownName(name);
        const fileName = project.id + '-' + file + '.json';
        download(fileName, JSON.stringify({
            project: project.id, name: name, codebook: EC.getCategorySchema(), review: JSON.parse(reviewerFileText(state.reviewer)),
            sources: papers.map(({id, title, authors, year, doi, version_id, licence}) =>
                ({id, title, authors, year, doi, version_id, licence})),
            drafts: serializeAll().drafts
        }, null, 2), 'application/json');
        dialog.close();
        const waiting = Object.keys(localConflicts).length;
        setSaveStatus(waiting ? 'error' : 'saved', 'Als ' + fileName + ' exportiert.' + (waiting ? ' ' + conflictMessage() : ''));
    };
    dialog.append(form);
    dialog.showModal();
}

// A name can be written in two ways and nobody checks it, so the person says whose file it is.
function openExport(data, fileName) {
    if (!soundExport(data)) {
        setSaveStatus('error', 'In ' + fileName + ' ist keine Bewertung zu diesem Projekt und diesen Textfassungen.');
        return;
    }
    const name = personName(data.name), own = ownName();
    const compare = function() {
        const label = (name || fileName.replace(/\.json$/i, '')).toLowerCase();
        const again = Object.values(peerTracks).some(function(peer) { return peer.label.toLowerCase() === label; });
        const count = addPeerReview(name || fileName.replace(/\.json$/i, ''), data.review.decisions, data.codebook.categories);
        if (count) { refreshAssess(); refreshCorpusList(); refreshAnnotations(); }
        setSaveStatus(count ? 'saved' : 'error', count ? count + (count === 1 ? ' Bewertung' : ' Bewertungen') + (name ? ' von ' + name : ' aus ' + fileName) + ' zum Vergleich geladen.' + (again ? ' Die frühere Datei mit diesem Namen ist ersetzt.' : '')
            : 'In ' + fileName + (Object.keys(data.drafts || {}).length ? ' sind nur Entwürfe. Verglichen werden gespeicherte Bewertungen.' : ' ist keine Bewertung zu diesem Projekt und diesen Textfassungen.'));
    };
    const dialog = annotationDialog(name ? 'Datei von ' + name : fileName), text = document.createElement('p');
    dialog.classList.add('pt-file');
    text.textContent = (name && own && name.toLowerCase() !== own.toLowerCase() ? 'Du arbeitest hier als „' + own + '“. ' : '') + 'Ist das deine eigene Arbeit? Dann kannst du hier weiterarbeiten. Wo sie von der Arbeit in diesem Browser abweicht, wirst du gefragt. Die Arbeit einer anderen Person wird nur zum Vergleich angezeigt.';
    dialog.append(text);
    annotationButton(dialog, 'Ja, weiterarbeiten', function() {
        dialog.close();
        const result = restoreOwnExport(data);
        if (name && !own && (result.ok || Object.keys(localConflicts).length)) ownName(name);
        setSaveStatus(result.ok ? 'saved' : 'error', result.message.trim());
        keepInput(function() { renderData(); renderScreening(); });
        const next = document.querySelector('[data-window]') || document.querySelector('.pt-peer-load');
        if (next) next.focus();
    });
    annotationButton(dialog, 'Nein, nur vergleichen', function() { dialog.close(); compare(); });
    dialog.showModal();
}

function loadProjectReviews() {
    peerTracks = {};
    (project.reviews || []).forEach(function(review) {
        const decisions = {};
        papers.forEach(function(p) {
            const r = review.decisions[p.id];
            if (!r) return;
            const evidence = {};
            Object.keys(r.evidence || {}).forEach(function(c) {
                evidence[c] = r.evidence[c].map(function(quote) { return { snippet: quote, term: quote.slice(0, 80), source_layer: 'paper' }; });
            });
            decisions[p.id] = Object.assign({}, r, { evidence: evidence, work_id: p.work_id, version_id: p.version_id });
        });
        addPeerReview(review.label, decisions, EC.getCategorySchema().categories.filter(function(c) { return !/^user_\d+$/.test(c.key); }));
    });
}

// An earlier editor kept the work of a project under other format names. It is copied once,
// so nobody loses a review by opening the newer page.
function adoptEarlierStorage() {
    try {
        [LS_KEY, SEARCH_TERMS_KEY].forEach(function(name) {
            const key = storageKey(name), suffix = name.slice(FORMAT.length);
            if (localStorage.getItem(key)) return;
            const old = Object.keys(localStorage).find(function(k) { return k.startsWith(storageKey('')) && k.endsWith(suffix); });
            if (old) localStorage.setItem(key, localStorage.getItem(old));
        });
    } catch (e) { console.warn('[PRISMA] earlier storage not read:', e.message); }
}

// Expert verification lives in the expert's own file. The agent record shown is the
// projection of that file onto the untouched agent track, rebuilt at load time rather
// than written back into the agent's file.
function projectExpertVerifications() {
    if (!agentTrack.reviewer) return;
    Object.keys(verificationRecords).forEach(function(key) {
        (verificationRecords[key] || []).forEach(function(entry) {
            if (!entry || entry.paper_id === undefined) return;
            if (entry.subject && entry.subject.reviewer && entry.subject.reviewer !== agentTrack.reviewer) return;
            const record = agentTrack.records[entry.paper_id];
            if (record) projectVerification(record, entry);
        });
    });
}

function projectVerification(record, entry) {
    if (!record || !entry || !entry.event || !entry.event.event_id) return record;
    ensureVerificationContract(record);
    const known = record.lifecycle.events.some(function(event) { return event.event_id === entry.event.event_id; });
    if (known) return record;
    applyVerificationProvenance(record, entry.reviewer_id, actorIds(entry.actor_ids), entry.activity_id,
        entry.event.event_type !== 'publication_approval');
    if (entry.annotation && entry.annotation.body) {
        record.annotations.push(JSON.parse(JSON.stringify(entry.annotation)));
        record.active_annotation_id = entry.annotation.annotation_id;
        applyAnnotationBody(record, entry.annotation.body);
    }
    record.lifecycle.events.push(JSON.parse(JSON.stringify(entry.event)));
    if (isLifecycleState(entry.event.to)) record.lifecycle.state = entry.event.to;
    return record;
}

// A paper is in the review queue while its agent record carries an AI Agent Review
// and no domain-expert verification has advanced it.
function awaitsVerification(paperId) {
    const record = agentTrack.records[paperId];
    return !!record && verificationView(record).lifecycle.state === 'ai-agent-reviewed';
}

// The hash the deterministic validator recorded over the exact annotation. PRISM
// computes no hash of its own, so an agent record without a check receipt is bound
// by annotation id alone and says so instead of carrying an invented value.
function subjectRecordHash(record, annotationId) {
    const checks = (record && Array.isArray(record.checks)) ? record.checks : [];
    let hash = null;
    checks.forEach(function(check) {
        const subject = check && check.subject;
        if (!subject || !subject.sha256) return;
        if (annotationId && subject.annotation_id && subject.annotation_id !== annotationId) return;
        hash = subject.sha256;
    });
    return hash;
}

function verificationEntry(paperId, subject, annotationId, event, reviewerId, correction) {
    const hash = subjectRecordHash(subject.record, annotationId);
    const entry = {
        verification_id: verificationEventId(),
        paper_id: paperId,
        subject: {
            reviewer: subject.reviewer || null,
            annotation_id: annotationId || null,
            record_sha256: hash || null,
            hash_status: hash ? 'deterministic_check_receipt' : 'not_recorded'
        },
        reviewer_id: String(reviewerId || '').trim(),
        actor_ids: actorIds(event.actor_ids),
        activity_id: event.activity_id,
        result: event.result,
        at: event.at,
        event: JSON.parse(JSON.stringify(event))
    };
    if (event.note) entry.note = event.note;
    if (correction) entry.annotation = JSON.parse(JSON.stringify(correction));
    return entry;
}

// Corpus full-text index (FR-12 corpus search) + document fetch (FR-11)

function loadCorpusIndex() {
    if (project) return Promise.resolve(corpusIndex);
    if (corpusIndexPromise) return corpusIndexPromise;
    corpusIndexPromise = fetch('data/fulltext_index.json')
        .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function(d) { corpusIndex = d.papers || {}; return corpusIndex; })
        .catch(function(e) { console.warn('[PRISMA] corpus index load failed:', e.message); corpusIndex = {}; return corpusIndex; });
    return corpusIndexPromise;
}

// The served knowledge document of a paper, which carries the LLM-Wissensdestillat layer.
function fetchPaperText(p) {
    if (!p.knowledge_doc) return Promise.resolve(null);
    if (textCache[p.id] !== undefined) return Promise.resolve(textCache[p.id]);
    return fetch(encodeURI(p.knowledge_doc))
        .then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
        .then(function(t) { textCache[p.id] = t; return t; })
        .catch(function() { textCache[p.id] = null; return null; });
}

// The Docling full texts live in docs/data/fulltext/ (gitignored, local clone only, mostly
// copyrighted). The manifest says which papers have one, so abstract-only papers show that
// state and no 404 is fired for them.
// The manifest is excluded from version control and never published, so its presence
// also tells PRISM that it runs from a local project copy, the precondition for
// editing (ADR-042).
let manifestReachable = false;
function loadFulltextManifest() {
    if (fulltextManifest !== null) return Promise.resolve(fulltextManifest);
    return fetch('data/fulltext_manifest.json')
        .then(function(r) { manifestReachable = !!r.ok; return r.ok ? r.json() : {}; })
        .then(function(d) { fulltextManifest = d || {}; return fulltextManifest; })
        .catch(function() { manifestReachable = false; fulltextManifest = {}; return fulltextManifest; });
}

// Editing writes into a local clone through File System Access. The published copy
// has neither, so it renders read-only without a mode switch.
function localEditingAvailable() {
    return (fsSupported() || !!localServer) && manifestReachable;
}

// src/publish/serve.py runs inside the clone and writes the reviewer files itself, so a
// reviewer never picks a folder or grants the browser access. It marks its responses,
// so GitHub Pages and other static servers are recognised without a failing request,
// and the folder picker stays the fallback there.
function loadLocalServer() {
    if (acceptanceMode || typeof fetch !== 'function') return Promise.resolve(null);
    return fetch('prisma.html', { method: 'HEAD', cache: 'no-store' })
        .then(function(r) { return r.headers.get('X-Prism-Clone') ? fetch('/__prism/clone', { cache: 'no-store' }) : null; })
        .then(function(r) { return r && r.ok ? r.json() : null; })
        .catch(function() { return null; })
        .then(function(info) {
            localServer = info && typeof info.name === 'string' && Array.isArray(info.reviewers) ? info : null;
            return localServer;
        });
}

// The surface of a File System Access directory handle that the read, merge and write
// path uses, backed by the server, so that path runs unchanged.
function serverFolderHandle(info) {
    const base = '/__prism/screening/';
    // every request of the handle fails with one message a reviewer can act on
    const request = function(url, options) {
        return fetch(url, options).catch(function() {
            throw new Error('Der lokale Server ist nicht erreichbar. Läuft das PRISM-Fenster noch?');
        });
    };
    function fileHandle(name) {
        return {
            kind: 'file',
            name: name,
            getFile: function() {
                return request(base + encodeURIComponent(name), { cache: 'no-store' }).then(function(r) {
                    // an absent file reads as empty, which the readers treat as absent
                    if (r.status === 404) return '';
                    if (!r.ok) throw new Error(name + ' ist nicht lesbar (' + r.status + ').');
                    return r.text();
                }).then(function(text) { return { text: function() { return Promise.resolve(text); } }; });
            },
            createWritable: function() {
                let body = '';
                return Promise.resolve({
                    write: function(value) { body = String(value); return Promise.resolve(); },
                    close: function() {
                        return request(base + encodeURIComponent(name), {
                            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: body
                        }).then(function(r) {
                            if (r.ok) return;
                            return r.text().then(function(message) { throw new Error(message || ('Server antwortet ' + r.status + '.')); });
                        });
                    }
                });
            }
        };
    }
    return {
        kind: 'directory',
        name: info.name,
        server: true,
        getFileHandle: function(name) { return Promise.resolve(fileHandle(name)); },
        values: async function*() {
            const r = await request(base, { cache: 'no-store' });
            if (!r.ok) throw new Error('Der Ordner docs/data/screening ist nicht lesbar.');
            const names = await r.json();
            for (const name of names) yield fileHandle(name);
        },
        isSameEntry: function(other) { return Promise.resolve(!!other && other.server === true && other.name === info.name); }
    };
}

async function connectLocalServer() {
    if (!canEdit() || !localServer) return;
    try {
        await connectHandle(serverFolderHandle(localServer));
    } catch (e) {
        console.warn('[PRISMA] local server connect failed:', e);
        screeningHandle = null;
        setSaveStatus('error', 'Projektordner nicht lesbar: ' + (e.message || e) + '. Browser-Zwischenstand bleibt erhalten.');
        renderData(document.getElementById('pt-data-inline'));
    }
}

function hasFullText(p) {
    const source = fulltextManifest && fulltextManifest[p.id];
    if (!source || source.src === 'none') return false;
    return !(source.version_id && p.version_id && source.version_id !== p.version_id);
}

function fetchFullText(p) {
    if (fullTextCache[p.id] !== undefined) return Promise.resolve(fullTextCache[p.id]);
    if (fulltextManifest && !hasFullText(p)) { fullTextCache[p.id] = null; return Promise.resolve(null); }
    return fetch('data/fulltext/' + encodeURIComponent(p.id) + '.md')
        .then(function(r) { return r.ok ? r.text() : null; })
        .then(function(t) { fullTextCache[p.id] = t; return t; })
        .catch(function() { fullTextCache[p.id] = null; return null; });
}

function countOcc(hay, needle) {
    if (!needle) return 0;
    let n = 0, pos = 0, idx;
    while ((idx = hay.indexOf(needle, pos)) !== -1) { n++; pos = idx + needle.length; }
    return n;
}

function normalizeSearchText(value) {
    return replaceGlyphNames(String(value || '')).normalize('NFKC').toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase().replace(/\s+/g, ' ').trim();
}

// The searchable form of a paper is kept, since a large project would stall at every letter.
const searchForms = new WeakMap();
function searchForm(p, entry) {
    const known = searchForms.get(p);
    if (known && known.source === entry.x) return known;
    const form = {
        source: entry.x,
        title: normalizeSearchText(p.title || entry.t),
        author: normalizeSearchText([p.authors, p.author_year, entry.ay].filter(Boolean).join(' ')),
        doi: normalizeSearchText(p.doi), id: normalizeSearchText(p.id), body: normalizeSearchText(entry.x)
    };
    searchForms.set(p, form);
    return form;
}

function corpusSearchResults(query) {
    const q = normalizeSearchText(query);
    if (!q || !corpusIndex) return [];
    return papers.map(function(p, index) {
        const { title, author, doi, id, body } = searchForm(p, corpusIndex[p.id] || {});
        let rank = 99, kind = '', count = 0;
        if (title === q) { rank = 0; kind = 'Exakter Titel'; count = 1; }
        else if (title.indexOf(q) !== -1) { rank = 1; kind = 'Titel'; count = countOcc(title, q); }
        else if (author.indexOf(q) !== -1) { rank = 2; kind = 'Autor:in/Jahr'; count = countOcc(author, q); }
        else if (doi && doi.indexOf(q) !== -1) { rank = 3; kind = 'DOI'; count = countOcc(doi, q); }
        else if (id && id.indexOf(q) !== -1) { rank = 4; kind = 'Paper-ID'; count = countOcc(id, q); }
        else if (body.indexOf(q) !== -1) { rank = 5; kind = 'Text'; count = countOcc(body, q); }
        return { paper: p, index: index, rank: rank, kind: kind, count: count };
    }).filter(function(x) { return x.rank < 99; }).sort(function(a, b) {
        return a.rank - b.rank || a.index - b.index;
    });
}

// Analysis coding vocabulary (FR-14, ADR-026) --------------------------------
// The static app cannot read the YAML, so a committed build step emits it as JSON
// (the single-source rule of ADR-026). Loaded once at init like the full-text
// manifest; the headless harness injects window.__ANALYSIS_FIELDS__ instead.
function applyAnalysisVocab(d) {
    if (!d) return;
    anFields = Array.isArray(d.fields) ? d.fields : [];
    anStudyTypes = Array.isArray(d.study_types) ? d.study_types : [];
    anStudyTypeLabels = (d.study_type && d.study_type.value_labels) || {};
    anVocabVersion = d.version || '';
}
function loadAnalysisFields() {
    if (window.__ANALYSIS_FIELDS__) { applyAnalysisVocab(window.__ANALYSIS_FIELDS__); return Promise.resolve(anFields); }
    if (anFields.length) return Promise.resolve(anFields);
    return fetch('data/analysis_fields.json')
        .then(function(r) { return r.ok ? r.json() : null; })
        .then(function(d) { applyAnalysisVocab(d); return anFields; })
        .catch(function(e) { console.warn('[PRISMA] analysis fields load failed:', e.message); return anFields; });
}
function anField(name) { for (let i = 0; i < anFields.length; i++) if (anFields[i].name === name) return anFields[i]; return null; }
function anVocab(name) { const f = anField(name); return (f && f.values) || []; }
function anCodedFields() { return anFields.filter(function(f) { return !f.free_text; }); }

// The AN_ fields the coder fills, in the order of the loaded vocabulary.
function anFieldNames() { return anFields.map(function(f) { return f.name; }); }

// Read the analysis sub-object off a decision record, tolerating a legacy record
// with no analysis part (backward compatible): missing reads as empty.
function readAnalysis(dec) {
    const a = (dec && dec.analysis) || {};
    return { fields: a.fields || {}, undecidable: a.undecidable || {} };
}

// Keep only values in the frozen vocabulary; a multi field becomes a sorted,
// de-duplicated array, a single field a single valid string, free text verbatim.
// This is the enforcement point: no value outside categories.yaml survives,
// on capture, import, or export. Unknown fields and undecidable toggles on
// unknown fields are dropped.
function expectedCodingBasis(textSource) {
    return textSource === 'raw' ? 'Fulltext'
        : (textSource === 'abstract' ? 'Abstract'
            : (textSource === 'knowledge_doc' ? 'Knowledge_Doc' : null));
}

function sanitizeAnalysis(raw, textSource) {
    raw = raw || {};
    const inF = raw.fields || {}, inU = raw.undecidable || {};
    const outF = {}, outU = {};
    anFields.forEach(function(f) {
        const v = inF[f.name];
        if (f.free_text) {
            if (v != null && String(v).trim() !== '') outF[f.name] = String(v);
            return;
        }
        const vocab = f.values || [];
        if (inU[f.name]) {
            outU[f.name] = true;
            return;
        }
        if (f.multi) {
            const arr = (Array.isArray(v) ? v : (v != null ? [v] : []))
                .filter(function(x) { return vocab.indexOf(x) !== -1; });
            let uniq = arr.filter(function(x, i) { return arr.indexOf(x) === i; });
            // `None` denotes the absence of a substantive code. Imported legacy
            // combinations therefore keep the substantive codes and drop `None`.
            if (uniq.length > 1 && uniq.indexOf('None') !== -1)
                uniq = uniq.filter(function(x) { return x !== 'None'; });
            uniq.sort();
            if (uniq.length) outF[f.name] = uniq;
        } else {
            if (vocab.indexOf(v) !== -1) outF[f.name] = v;
        }
    });
    // Studientyp travels with the analysis capture (required for Include,
    // update-protocol D); its closed list is study_types from the same YAML source.
    // Same strictness as the AN_ fields; no undecidable toggle, its vocabulary
    // carries Unclear itself.
    if (anStudyTypes.indexOf(inF.Studientyp) !== -1) outF.Studientyp = inF.Studientyp;
    const expected = expectedCodingBasis(textSource);
    if (expected) {
        outF.AN_Coding_Basis = expected;
        delete outU.AN_Coding_Basis;
    }
    const out = { fields: outF, undecidable: outU };
    // The codebook version of the annotation survives every sanitize, so a field
    // introduced later reads as not collected rather than as missing. A record
    // without it counts as v1.3.
    if (/^[0-9]+([.][0-9]+){1,2}$/.test(String(raw.codebook_version || ''))) out.codebook_version = String(raw.codebook_version);
    return out;
}

// Store the coder's analysis on the committed Include record, sanitized. This is
// the only writer of the analysis sub-object; it never touches the binding
// screening fields (categories, decision, override, reason, evidence), so the
// screening record stays byte-identical (the HARD boundary of FR-14).
function setAnalysis(pid, raw) {
    if (!canEdit()) return;
    const rec = curDec()[pid];
    if (!rec || rec.decision !== 'Include') return;
    rec.analysis = sanitizeAnalysis(raw, rec.text_source);
    save();
    refreshCorpusList();
}

// The AN_ analysis fields are coded only by AI agents (ADR-045). A human record needs
// none and a human session offers no analysis step; an analysis part a human record
// already carries is loaded and written back as it stands.
function analysisRequired(dec) { return !!dec && dec.decision === 'Include' && dec.actor === 'agent'; }
function analysisStepOffered() { return runActor === 'agent' || acceptanceMode; }

function analysisRequirements(dec) {
    if (!dec || dec.decision !== 'Include') return { ok: true, missing: [] };
    const raw = readAnalysis(dec);
    const a = sanitizeAnalysis(raw, dec.text_source);
    const f = a.fields, u = a.undecidable;
    const missing = [];
    if (!f.Studientyp) missing.push('Studientyp');
    const expected = expectedCodingBasis(dec.text_source);
    if (!expected) missing.push('lesbare Textquelle');
    else if (raw.fields.AN_Coding_Basis !== expected) missing.push('AN_Coding_Basis = ' + expected);
    anFields.forEach(function(fd) {
        if (fd.free_text || fd.name === 'AN_Coding_Basis') return;
        const binding = !fd.optional || (FULLTEXT_FIELDS.indexOf(fd.name) !== -1 && expected === 'Fulltext');
        if (!binding) return;
        const v = f[fd.name];
        const filled = fd.multi ? Array.isArray(v) && v.length > 0 : !!v;
        if (!filled && !u[fd.name]) missing.push(fd.name);
    });
    return { ok: missing.length === 0, missing: missing };
}

// The AN_Notes export value: the free note plus one machine-countable line per
// nicht-entscheidbar field, "Feldname: nicht entscheidbar aus <Basis>"
// (update-protocol C). No new vocabulary code is introduced; the frozen schema
// stays untouched.
function analysisNotes(analysis) {
    const a = analysis || {}, f = a.fields || {}, u = a.undecidable || {};
    const basis = f.AN_Coding_Basis || 'unbekannt';
    const lines = [];
    const note = (f.AN_Notes || '').trim();
    if (note) lines.push(note);
    anCodedFields().forEach(function(fd) {
        if (u[fd.name]) lines.push(fd.name + ': nicht entscheidbar aus ' + basis);
    });
    return lines.join('\n');
}

// Fields that the host requires only where the full text was coded.
const FULLTEXT_FIELDS = HOST.fulltextFields || [];
function fulltextHint(name, analysis) {
    const f = (analysis && analysis.fields) || {}, u = (analysis && analysis.undecidable) || {};
    if (f.AN_Coding_Basis !== 'Fulltext') return '';
    if (u[name]) return '';
    if ((f[name] || []).length) return '';
    return 'Bei Volltext-Basis erforderlich.';
}

// Split a served knowledge document into its two epistemic layers (M3, ADR-016).
// Historical served docs concatenate a paper layer (Abstract, Key Concepts, Full Text)
// and a machine-extraction layer that starts at "## Kernbefund". Current source-bound
// preparation docs are distillates throughout, so their frontmatter and title also stay
// in the AI layer rather than being exposed as original paper text.
function splitDocLayers(md) {
    let lines = (md || '').split(/\r?\n/);
    let b = -1;
    for (let i = 0; i < lines.length; i++) {
        if (/^##\s+Core statements\b/i.test(lines[i])) return { paper: '', ai: md || '' };
        if (/^##\s+Kernbefund\b/.test(lines[i])) { b = i; break; }
    }
    if (b === -1) return { paper: md || '', ai: '' };
    let s = b, k = b - 1;
    while (k >= 0 && /^\s*$/.test(lines[k])) k--;
    if (k >= 0 && /^#\s+/.test(lines[k])) s = k;
    return { paper: lines.slice(0, s).join('\n'), ai: lines.slice(s).join('\n') };
}

// ---- minimal Markdown renderer (no dependency, NFR-01/architecture rule) ----
function stripFrontmatter(md) { return md.replace(/^---\s*\n[\s\S]*?\n---\s*\n/, ''); }

function normalizedLine(s) {
    return String(s || '').replace(/^#{1,6}\s+/, '').replace(/[\s\p{P}]+/gu, ' ').trim().toLowerCase();
}

function normalizedSourceUrl(raw) {
    const value = String(raw || '').trim();
    if (!value) return '';
    try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
    } catch (e) { return ''; }
}

function urlOnlyLine(line) {
    const value = String(line || '').trim();
    const raw = value.replace(/^<(.+)>$/, '$1');
    const markdown = raw.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/i);
    if (markdown && markdown[1] === markdown[2]) return normalizedSourceUrl(markdown[2]);
    return /^https?:\/\/\S+$/i.test(raw) ? normalizedSourceUrl(raw) : '';
}

function sameSourceUrl(candidate, canonical) {
    const a = normalizedSourceUrl(candidate), b = normalizedSourceUrl(canonical);
    if (!a || !b) return false;
    try {
        const left = new URL(a), right = new URL(b);
        const pathKey = function(url) { return url.pathname.toLowerCase().replace(/[^a-z0-9]/g, ''); };
        return left.hostname.toLowerCase() === right.hostname.toLowerCase() && pathKey(left) === pathKey(right);
    } catch (e) { return false; }
}

function authorDisplay(paper) {
    if (paper && String(paper.authors || '').trim()) return String(paper.authors).trim();
    return String((paper && paper.author_year) || '').trim()
        .replace(/\s*\(?(?:18|19|20)\d{2}[a-z]?\)?\s*$/i, '')
        .replace(/[\s,;]+$/, '') || 'nicht angegeben';
}

// Docling writes &, < and > of the PDF text as HTML entities into its Markdown, and the
// renderer escapes once more on output, which showed "&amp;" literally. The reading text
// is decoded once here, at its entry into the reader, never in the stored file whose
// hash binds the source. One pass, so "&amp;lt;" becomes the literal "&lt;" of the PDF.
function decodeConverterEntities(text) {
    return decodeConverterGlyphs(String(text || '').replace(/&(amp|lt|gt);/g, function(match, name) {
        return { amp: '&', lt: '<', gt: '>' }[name];
    }));
}

// Docling writes glyphs of the publishers' symbol fonts without a Unicode mapping as
// "/C" plus the glyph number, set off by spaces. The table holds only the numbers met
// in converted articles: /C15 opens list items, /C19 is an acute accent before its letter,
// /C0 a minus, /C2 a multiplication sign and /C211 a copyright sign. An unknown number stays
// visible rather than guessed.
const CONVERTER_GLYPHS = { 0: '−', 2: '×', 15: '•', 211: '©' };
function decodeConverterGlyphs(text) {
    return String(text || '')
        // a bullet glyph after a list marker repeats the marker
        .replace(/^(\s*[-*]\s+)\/C15\s+/gm, '$1')
        .replace(/(\S) ?\/C19 ?([A-Za-z])/g, function(match, before, letter) {
            return before + (letter + '́').normalize('NFC');
        })
        .replace(/ ?\/C0 (?=\d)/g, ' −')
        .replace(/\/C(\d{1,3})(?![0-9])/g, function(match, number) {
            return Object.prototype.hasOwnProperty.call(CONVERTER_GLYPHS, number) ? CONVERTER_GLYPHS[number] : match;
        });
}

// Publisher cover pages (Taylor & Francis download sheet, ACM Digital Library sheet)
// precede the article in converted PDFs. Each marker is a line that occurs only on such a
// sheet. The rule is conservative: the first marker must sit among the first lines, at
// least three distinct markers must occur within the leading window, and everything up
// to the last of them is skipped, together with at most three short residue lines before
// the next heading (sponsor names, a stray glyph). The stored text stays unchanged; the
// skip happens at render time only.
const COVER_MARKERS = [
    /^ISSN:\s/i,
    /^To cite this article:/i,
    /^To link to this article:/i,
    /^Published online:/i,
    /^Submit your article to this journal/i,
    /^Article views:/i,
    /^View related articles/i,
    /^View Crossmark data/i,
    /^Citing articles:/i,
    /^CrossMark$/i,
    /^Full Terms & Conditions of access and use/i,
    /^Latest updates:\s*h(?:tt)?ps?:\/\/dl\.acm\.org\//i,
    /^RESEARCH-ARTICLE$/,
    /^Open Access Support provided by:/i,
    /^PDF Download\b/i,
    /^Citation in BibTeX format$/i,
    /^Conference Sponsors:/i
];
const COVER_FIRST_MARKER_WITHIN = 8;   // non-empty lines from the start
const COVER_WINDOW = 60;               // non-empty lines searched for markers
const COVER_MIN_MARKERS = 3;

function coverMarkerIndex(line) {
    const value = String(line || '').trim().replace(/^#{1,6}\s+/, '');
    for (let m = 0; m < COVER_MARKERS.length; m++) if (COVER_MARKERS[m].test(value)) return m;
    return -1;
}

// Returns the line index at which the article starts, or 0 when no cover page is found.
function publisherCoverEnd(lines) {
    let seen = 0, last = -1, first = -1;
    const distinct = {};
    for (let i = 0; i < lines.length && seen < COVER_WINDOW; i++) {
        if (!lines[i].trim()) continue;
        seen++;
        const m = coverMarkerIndex(lines[i]);
        if (m === -1) continue;
        if (first === -1) {
            if (seen > COVER_FIRST_MARKER_WITHIN) return 0;
            first = i;
        }
        distinct[m] = true;
        last = i;
    }
    if (first === -1 || Object.keys(distinct).length < COVER_MIN_MARKERS) return 0;
    let end = last + 1, residue = 0;
    for (let k = end; k < lines.length; k++) {
        const value = lines[k].trim();
        if (!value) continue;
        if (/^#{1,6}\s/.test(value) || residue >= 3 || value.length > 40) break;
        residue++;
        end = k + 1;
    }
    // residue only counts when a heading follows it; otherwise it may be the article's
    // first paragraph and stays
    let next = end;
    while (next < lines.length && !lines[next].trim()) next++;
    if (residue && !(next < lines.length && /^#{1,6}\s/.test(lines[next].trim()))) end = last + 1;
    return end;
}

// Elsevier pre-proof PDFs repeat "Journal Pre-proof" as a page header, which the
// conversion leaves as a heading, as a line of its own and glued to paragraph ends, so
// the exact phrase is removed wherever it stands. "Accepted Manuscript" is removed only
// as a line of its own, since in licence sentences and as the version value "Accepted
// Manuscript (AM)" of a repository cover sheet it is text. Render time only.
function withoutConverterBoilerplate(lines) {
    return lines.filter(function(line) {
        return !/^(?:#{1,6}\s+)?(?:Journal Pre-proof|Accepted Manuscript)\s*$/i.test(line.trim());
    }).map(function(line) {
        return line.indexOf('Journal Pre-proof') === -1 ? line : line.replace(/\s*Journal Pre-proof(?=\s|$)/g, '');
    });
}

// Headings that may stand before the first body section without ending the front part,
// as they occur in the reading layer (ACM classification, Royal Society front matter).
const FRONT_HEADING = /^(?:abstract|zusammenfassung|kurzfassung|summary|key ?words?|schlüsselwörter|highlights|article info|ccs concepts|acm reference format|subject areas|author for correspondence)\b/i;

// A heading that repeats the record title is dropped wherever it stands before the
// first body section heading, since the structured title above the text carries it.
// The comparison ignores case, punctuation and whitespace.
function withoutTitleHeadings(lines, title) {
    if (!title) return lines;
    let front = true;
    return lines.filter(function(line) {
        const hm = front && line.trim().match(/^#{1,6}\s+(.*)$/);
        if (!hm) return true;
        if (normalizedLine(hm[1]) === title) return false;
        if (!FRONT_HEADING.test(hm[1].trim())) front = false;
        return true;
    });
}

const ARXIV_HTML_MARKER = /^#\s+Direct arXiv original-source HTML text extraction\s*$/i;
const ARXIV_SEC_NUM = /^(?:[1-9](?:\.[1-9]){0,2}|[A-Z](?:\.[1-9]){1,2})$/;
const ARXIV_SOLO_HEADING = /^(?:references|acknowledgm?ents|limitations|ethics statement|broader impact|appendix)\s*$/i;

// BeautifulSoup line-per-node HTML extractions from arXiv have no blank lines between
// paragraphs and split numbered headings and inline tags across separate lines. Reshape
// them at render time into standard Markdown headings and paragraphs.
function formatArxivHtmlExtraction(lines) {
    let idx = lines.findIndex(function(l, k) { return k < 120 && /^abstract\s*$/i.test(l.trim()); });
    if (idx === -1) idx = 0;
    const out = ['## Abstract', ''];
    let para = [];
    function flushPara() {
        if (!para.length) return;
        let text = '';
        for (let p = 0; p < para.length; p++) {
            const tok = para[p];
            if (!text) { text = tok; continue; }
            if (/^[,.;:!?)\]]/.test(tok) || /[(\[]$/.test(text)) text += tok;
            else text += ' ' + tok;
        }
        out.push(text, '');
        para = [];
    }
    let i = idx + 1;
    while (i < lines.length) {
        const s = (lines[i] || '').trim();
        if (!s) { i++; continue; }
        // Drop standalone footnote numbers and Contact header between Abstract and 1 Introduction
        if (out.length <= 4 && (/^contact:\s*$/i.test(s) || /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(s))) {
            i++; continue;
        }
        const next = i + 1 < lines.length ? (lines[i + 1] || '').trim() : '';
        if (ARXIV_SEC_NUM.test(s) && next && /^[A-Z][a-z]/.test(next) && next.length <= 90 &&
            !/^(?:Contact:|We upload\b)/i.test(next)) {
            flushPara();
            let heading = s + ' ' + next;
            i += 2;
            while (i < lines.length) {
                const cont = (lines[i] || '').trim();
                if (!cont) { i++; break; }
                if (/^:/.test(cont)) { heading += cont; i++; break; }
                if (/(?:\bof|\bin|\()$/.test(heading) && cont.length <= 45) {
                    heading += (/[(]$/.test(heading) ? '' : ' ') + cont;
                    i++;
                    if (/\)$/.test(cont)) break;
                    continue;
                }
                break;
            }
            const hashes = s.indexOf('.') === -1 ? '##' : '###';
            out.push(hashes + ' ' + heading.replace(/\.$/, ''), '');
            continue;
        }
        if (ARXIV_SOLO_HEADING.test(s)) {
            flushPara();
            out.push('## ' + s, '');
            i++; continue;
        }
        if (/^(?:Figure|Table)\s+\d+\s*:$/i.test(s) && next) {
            flushPara();
            out.push('**' + s + '** ' + next, '');
            i += 2; continue;
        }
        para.push(s);
        const joinedLen = para.reduce(function(n, t) { return n + t.length + 1; }, 0);
        if (/[.!?]["')\]]?$/.test(s) && joinedLen >= 260 && !/\b(?:et al|Fig|Tab|Sec|Eq|vs|cf|e\.g|i\.e)\.$/i.test(s) &&
            next && /^[A-Z"]/.test(next)) {
            flushPara();
        }
        i++;
    }
    flushPara();
    return out.join('\n').trim();
}

// Full-text sources vary between publisher Markdown and Docling output. Prefer an
// explicit Abstract/Zusammenfassung heading near the document start. Otherwise only
// remove a leading title and metadata lines that match the structured corpus record;
// no unknown prose is discarded.
function paperBodyMarkdown(md, paper) {
    const clean = decodeConverterEntities(stripFrontmatter(md || ''));
    let lines = clean.split(/\r?\n/);
    if (lines.length && ARXIV_HTML_MARKER.test(lines[0].trim())) {
        return formatArxivHtmlExtraction(lines);
    }
    const sourceUrl = normalizedSourceUrl(paper && paper.url);
    if (sourceUrl) lines = lines.filter(function(line) {
        const candidate = urlOnlyLine(line);
        return !candidate || !sameSourceUrl(candidate, sourceUrl);
    });
    lines = withoutConverterBoilerplate(lines);
    const title = normalizedLine(paper && paper.title);
    const abstractAt = lines.findIndex(function(line, i) {
        return i < 100 && /^#{1,6}\s+(abstract|zusammenfassung|kurzfassung)\s*$/i.test(line.trim());
    });
    if (abstractAt !== -1) return withoutTitleHeadings(lines.slice(abstractAt), title).join('\n').trim();

    lines = lines.slice(publisherCoverEnd(lines));
    while (lines.length && !lines[0].trim()) lines.shift();
    if (lines.length && title && normalizedLine(lines[0]) === title) lines.shift();
    // Docling often sets the title as a heading below the journal line; the structured
    // title above the text already carries it
    const titleHeading = title ? lines.findIndex(function(line, i) {
        return i < 40 && /^#{1,6}\s/.test(line.trim()) && normalizedLine(line.trim().replace(/^#{1,6}\s+/, '')) === title;
    }) : -1;
    if (titleHeading !== -1) lines.splice(titleHeading, 1);
    lines = withoutTitleHeadings(lines, title);
    while (lines.length && !lines[0].trim()) lines.shift();
    const known = [paper && paper.authors, paper && paper.author_year, paper && paper.journal]
        .map(normalizedLine).filter(Boolean);
    while (lines.length && (known.indexOf(normalizedLine(lines[0])) !== -1 || urlOnlyLine(lines[0]))) {
        lines.shift();
        while (lines.length && !lines[0].trim()) lines.shift();
    }
    return lines.join('\n').trim();
}

function inlineMd(s) {
    s = EC.escapeHtml(s);
    s = s.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1');
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    return s;
}

// Docling writes PDF glyphs without a Unicode mapping as /uniXXXX. Exactly four hex
// digits are read, because a longer match would swallow following letters
// ("/uniFB01eld" is "field", not U+FB01E). Ligatures resolve to their letters so that
// search and pins see ordinary text.
function replaceGlyphNames(value) {
    const text = String(value || '')
        .replace(/(\p{L})\/uniFB0([0-4]) (?=\p{Ll})/gu, function(match, before, n) { return before + ['ff', 'fi', 'fl', 'ffi', 'ffl'][n]; });
    return joinLigatures(text.replace(/\/uni([0-9A-Fa-f]{4})/g, function(match, hex) {
        const cp = parseInt(hex, 16);
        if (cp >= 0xD800 && cp <= 0xDFFF) return match;
        const ch = String.fromCodePoint(cp);
        return cp >= 0xFB00 && cp <= 0xFB06 ? ch.normalize('NFKC') : ch;
    }));
}

// The converter also sets a ligature off by spaces ("Arti fi cial", "the fi eld", "sta ff to").
// It always belongs to the word on one side. The lists decide whether the other side is a word
// of its own; they were read off the texts of this corpus. Only the display changes, the stored
// text keeps its spaces, so a quotation from it is repaired the same way before it is located.
const LIGATURE_START = /^(?:fi(?:eld|rst|nd|nal|nan|ve|ll|ts?$|tt|fth|ft|gur|le|lm|lter|sh|x|ction|ne|re|rm|ght|ber|ng)|fl(?:ow|at|ag|aw|ex|oat|oor|our|uen|uid|y|ood|ash))/;
const LIGATURE_STEM = /(?:^|-)(?:un|pre|re|dis|mis|in|over|non|self)?(?:de|re|con|pro|bene|ful|pre|suf|af|out|mis|ef|dif|super|trans|sacri|speci|brie|debrie|staf)$/i;
const LIGATURE_END = /(?:^|-)(?:o|di|sta|sti|stu|cli|bu|pu|cu|cuto|sheri|tari|playo)$/i;
const LIGATURE_SUFFIX = /^(?:e[drn]|er|ing|ic|s$|ect|icul|us|ract|le|ie|set|line|ort)/;
function joinLigatures(text) {
    return text.replace(/(^|[\s(\[„“"'‘’-])((?:[\p{L}\d]+-)*\p{L}*)( ?)(?<![\p{L}\d])(ffi|ffl|ff|fi|fl)( ?)(?![\p{Lu}\d])(\p{Ll}*)/gu, function(match, open, left, gap, lig, space, right) {
        if (left && !gap) return match;
        const word = lig + right;
        const own = gap && LIGATURE_START.test(word) && !LIGATURE_STEM.test(left) && !(lig === 'fl' && /(?:^|-)in$|^work$/i.test(left));
        const apart = space && right && lig === 'ff' && LIGATURE_END.test(left) && !LIGATURE_SUFFIX.test(right);
        return open + left + (own ? gap : '') + lig + (apart || !right ? space : '') + right;
    }).replace(/(\p{L}ff) (?=[,.;:)?!])/gu, '$1');
}

function isTableSeparator(line) {
    const value = String(line || '');
    return value.indexOf('|') !== -1 && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(value);
}

function isTableStart(lines, i) {
    return /^\s*\|/.test(lines[i] || '') && isTableSeparator(lines[i + 1]);
}

function tableCells(line) {
    let s = String(line || '').trim();
    if (s.charAt(0) === '|') s = s.slice(1);
    if (s.charAt(s.length - 1) === '|') s = s.slice(0, -1);
    return s.split('|').map(function(cell) { return cell.trim(); });
}

// GFM pipe table: the header row precedes the |---| separator. Cells pass through the
// same escaping as paragraphs. The wrapper scrolls horizontally so the reading pane
// itself never does.
function renderTable(lines, i) {
    const head = tableCells(lines[i]);
    let k = i + 2;
    const rows = [];
    while (k < lines.length && /^\s*\|/.test(lines[k])) { rows.push(tableCells(lines[k])); k++; }
    const width = Math.max(head.length, rows.reduce(function(m, r) { return Math.max(m, r.length); }, 0));
    const cells = function(row, tag) {
        let out = '';
        for (let c = 0; c < width; c++) out += '<' + tag + '>' + inlineMd(row[c] || '') + '</' + tag + '>';
        return out;
    };
    // a wide table scrolls on its own and Chromium makes it a tab stop, so it gets a name
    const html = '<div class="pt-doc-table" role="region" aria-label="Tabelle"><table><thead><tr>' + cells(head, 'th') + '</tr></thead><tbody>' +
        rows.map(function(row) { return '<tr>' + cells(row, 'td') + '</tr>'; }).join('') + '</tbody></table></div>';
    return { html: html, next: k };
}

const GLOSSARY_HEADING = /acronyms|abbreviations|glossary|abk(ü|ue)rzungen|akronyme/i;

// Under an acronym heading, alternating one-line paragraphs of a short term and its
// expansion become a definition list. The pattern is read conservatively and stops at
// the first block that breaks it, so ordinary prose is never reshaped.
function glossaryPairs(lines, start) {
    const pairs = [];
    let k = start;
    const blank = function(n) { return n >= lines.length || !lines[n].trim(); };
    for (;;) {
        let a = k;
        while (a < lines.length && !lines[a].trim()) a++;
        if (a >= lines.length || /^#{1,6}\s/.test(lines[a]) || !blank(a + 1)) break;
        let b = a + 1;
        while (b < lines.length && !lines[b].trim()) b++;
        if (b >= lines.length || /^#{1,6}\s/.test(lines[b]) || !blank(b + 1)) break;
        const term = lines[a].trim(), definition = lines[b].trim();
        if (term.length > 15 || /[.!?;:,]/.test(term) || /^[-*>|]/.test(term) || /^[-*>|]/.test(definition)) break;
        pairs.push([term, definition]);
        k = b + 1;
    }
    return { pairs: pairs, next: k };
}

// Converted headings often keep the all-caps setting of the PDF ("ABSTRACT", "1 INTRODUCTION").
// They are set in sentence case. Short words other than function words keep their
// capitals, so "CCS CONCEPTS" reads "CCS concepts". A
// letter-spaced heading ("A R T I C L E I N F O") has no recoverable word boundaries and
// stays as written.
const HEADING_KEEP_LOWER = /^(a|an|the|of|in|on|at|to|for|and|or|by|as|is|its|vs|und|der|die|das|den|dem|des|im|zu|zur|zum|von|mit|für|auf|aus|bei|ein)$/i;
function headingCase(text) {
    const value = String(text || '');
    const letters = value.match(/\p{L}/gu) || [];
    if (letters.length < 4 || /\p{Ll}/u.test(value) || /^(?:\p{Lu} ){2,}\p{Lu}(?!\p{L})/u.test(value.trim())) return value;
    let first = true;
    return value.split(/(\s+)/).map(function(word) {
        if (!/\p{L}/u.test(word)) return word;
        const bare = word.replace(/[^\p{L}]/gu, '');
        let next = bare.length <= 3 && !HEADING_KEEP_LOWER.test(bare) ? word : word.toLowerCase();
        if (first) next = next.replace(/\p{L}/u, function(ch) { return ch.toUpperCase(); });
        first = false;
        return next;
    }).join('');
}

// Author and affiliation lines at the head of a converted full text are de-emphasised at
// render time and stay in the text, so search and pins still reach them. A short block
// counts when it names an author of the structured record or reads as an affiliation or
// contact line. Only the lead of the text is examined: it ends at an introduction
// heading, at the second long paragraph or after a fixed number of blocks.
const FRONT_MATTER_LINE = /(^contact\b|universit|institut|department|dept\.|faculty|fakultät|school of|college|hochschule|centre|center for|laborator|e-?mail|corresponding|orcid|@|edited by|received|accepted|revised|published online|handling editor)/i;
const BODY_START_HEADING = /^(?:\d+(?:\.\d+)*\.?\s+)?(introduction|einleitung|einführung|background|hintergrund|main)\b/i;
const FRONT_LEAD_BLOCKS = 14;
const FRONT_MAX_CHARS = 300;
const FRONT_MAX_WORDS = 18;
function authorSurnames(paper) {
    return String((paper && paper.authors) || '').split(';').map(function(name) {
        const parts = name.split(',');
        const surname = parts.length > 1 ? parts[0] : name.trim().split(/\s+/).pop();
        return String(surname || '').trim();
    }).filter(function(name) { return name.replace(/[^\p{L}]/gu, '').length >= 3; });
}
function frontMatterTest(paper) {
    const names = authorSurnames(paper).map(function(name) { return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); });
    const author = names.length ? new RegExp('(?:^|[^\\p{L}])(?:' + names.join('|') + ')(?!\\p{L})', 'u') : null;
    return function(text) {
        const value = String(text || '').trim();
        if (!value || value.length > FRONT_MAX_CHARS || /^(keywords?|key words|schlüsselwörter)\b/i.test(value)) return false;
        // a byline names the authors without ending as a sentence; a sentence about them is text
        if (author && author.test(value) && !/[.!?]["')\]]?$/.test(value)) return true;
        // an affiliation is a list of names and places, not a sentence; a contact address
        // marks the line whatever its length
        return FRONT_MATTER_LINE.test(value) && (value.indexOf('@') !== -1 || value.split(/\s+/).length <= FRONT_MAX_WORDS);
    };
}

// The keyword segment must follow a finished sentence of the same paragraph, so a
// paragraph that opens with "Keywords:" stays as the source sets it.
const TRAILING_KEYWORDS = /^(.*\S[.!?)\]])\s+(?:KEYWORDS?|KEY WORDS|Keywords?|Key words)\s*[:：]\s*(\S.*)$/;

// opts.paper marks the Paper layer: only there are front matter and heading case read.
function renderMarkdown(md, opts) {
    md = replaceGlyphNames(stripFrontmatter(md));
    let lines = md.split(/\r?\n/);
    let out = [], i = 0, inList = false;
    function closeList() { if (inList) { out.push('</ul>'); inList = false; } }
    const paperLayer = !!(opts && opts.paper);
    const isFront = paperLayer ? frontMatterTest(opts.paper) : function() { return false; };
    let lead = paperLayer, blocks = 0, longParagraphs = 0;
    function leadBlock() { if (lead && ++blocks > FRONT_LEAD_BLOCKS) lead = false; }
    while (i < lines.length) {
        const ln = lines[i];
        if (/^---\s*$/.test(ln)) {
            // skip an embedded yaml block (the note repeats a frontmatter inside "## Full Text")
            let k = i + 1;
            while (k < lines.length && !/^---\s*$/.test(lines[k])) k++;
            if (k < lines.length && k > i + 1) {
                const block = lines.slice(i + 1, k);
                const yamlish = block.every(function(b) {
                    return b.trim() === '' || /^[A-Za-z_][\w "'().\/:-]*:/.test(b) || /^-\s/.test(b);
                });
                if (yamlish) { i = k + 1; continue; }
            }
            closeList(); out.push('<hr class="pt-doc-hr">'); i++; continue;
        }
        if (/^\s*$/.test(ln)) { closeList(); i++; continue; }
        const hm = ln.match(/^(#{1,6})\s+(.*)$/);
        if (hm) {
            closeList();
            leadBlock();
            if (lead && BODY_START_HEADING.test(hm[2].trim())) lead = false;
            // an author name set as a heading is front matter, not a section
            if (lead && hm[2].length <= 120 && hm[2].indexOf(':') === -1 && !FRONT_MATTER_LINE.test(hm[2]) && isFront(hm[2])) {
                out.push('<p class="pt-doc-p pt-doc-front">' + inlineMd(hm[2]) + '</p>');
                i++;
                continue;
            }
            const lvl = Math.min(hm[1].length, 4);
            out.push('<h' + lvl + ' class="pt-doc-h' + lvl + '">' + inlineMd(paperLayer ? headingCase(hm[2]) : hm[2]) + '</h' + lvl + '>');
            i++;
            if (GLOSSARY_HEADING.test(hm[2])) {
                const glossary = glossaryPairs(lines, i);
                if (glossary.pairs.length >= 2) {
                    out.push('<dl class="pt-doc-dl">' + glossary.pairs.map(function(pair) {
                        return '<div><dt>' + inlineMd(pair[0]) + '</dt><dd>' + inlineMd(pair[1]) + '</dd></div>';
                    }).join('') + '</dl>');
                    i = glossary.next;
                }
            }
            continue;
        }
        if (isTableStart(lines, i)) {
            closeList();
            const table = renderTable(lines, i);
            out.push(table.html);
            i = table.next;
            continue;
        }
        const lm = ln.match(/^\s*[-*]\s+(.*)$/);
        if (lm) {
            if (!inList) { out.push('<ul class="pt-doc-ul">'); inList = true; leadBlock(); }
            out.push((lead && isFront(lm[1]) ? '<li class="pt-doc-front">' : '<li>') + inlineMd(lm[1]) + '</li>');
            i++;
            continue;
        }
        const bm = ln.match(/^>\s?(.*)$/);
        if (bm) { closeList(); out.push('<blockquote class="pt-doc-q">' + inlineMd(bm[1]) + '</blockquote>'); i++; continue; }
        closeList();
        const para = [ln]; i++;
        while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^#{1,6}\s/.test(lines[i]) &&
               !/^\s*[-*]\s/.test(lines[i]) && !/^---\s*$/.test(lines[i]) && !/^>\s?/.test(lines[i]) &&
               !isTableStart(lines, i)) { para.push(lines[i]); i++; }
        const text = para.join(' ');
        leadBlock();
        // a keyword list the conversion glued to the end of the abstract gets its own line;
        // only the last source line is read, so no following section is taken for keywords
        const keywords = lead && para[para.length - 1].match(TRAILING_KEYWORDS);
        if (keywords) {
            out.push('<p class="pt-doc-p">' + inlineMd(para.slice(0, -1).concat(keywords[1]).join(' ')) + '</p>' +
                '<p class="pt-doc-p pt-doc-keywords">Schlüsselwörter: ' + inlineMd(keywords[2]) + '</p>');
            if (text.length > 400 && ++longParagraphs >= 2) lead = false;
            continue;
        }
        const front = lead && isFront(text);
        if (lead && !front && text.length > 400 && ++longParagraphs >= 2) lead = false;
        out.push('<p class="pt-doc-p' + (front ? ' pt-doc-front' : '') + '">' + inlineMd(text) + '</p>');
    }
    closeList();
    return out.join('');
}

// Init

window.initializePrisma = function() {
    if (initialized) return;
    EC = window.EC;
    project = EC && EC.portableProject;
    if (project) groupLabels = project.groups;
    applyCategorySchema();
    selectedTermCat = ALL_CATS[0];
    if (!project) applyLifecycleContract();
    applyWorkVersionContract();
    initialized = true;
    // Ctrl+S (Cmd+S) saves in Bearbeiten from anywhere, and the browser's own page save
    // is never wanted here
    if (!pageListenersBound) {
        pageListenersBound = true;
        window.addEventListener('popstate', restoreFromUrl);
        window.addEventListener('storage', function(e) {
            // no key means that the whole storage was cleared
            if (canEdit() && (e.key === null || e.key === storageKey(LS_KEY) || project && e.key === EC.codesKey)) syncLocal(false);
        });
        // clearing the storage in the browser settings reports nothing
        document.addEventListener('visibilitychange', function() { if (!document.hidden && canEdit()) syncLocal(false); });
        // unsaved work exists in this window only
        window.addEventListener('beforeunload', function(e) { if (Object.keys(unsaved).length) e.preventDefault(); });
        document.addEventListener('keydown', function(e) {
            if (document.querySelector('dialog.pt-annotations[open]')) return;
            if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || String(e.key).toLowerCase() !== 's' || !canEdit()) return;
            e.preventDefault();
            saveCurrent();
        });
    }
    papers = (EC && EC.getAllPapers) ? (EC.getAllPapers() || []) : [];
    const query = new URLSearchParams(window.location.search);
    trialMode = !!project || query.get('trial') === '1';
    const requestedActor = query.get('actor') || (trialMode ? 'agent' : 'human');
    runActor = !project && requestedActor === 'agent' ? 'agent' : 'human';
    readFilterQuery(query);
    if (project) adoptEarlierStorage();
    loadLocal();
    const requestedReviewer = project ? 'demo' : normalizedReviewerKey(query.get('reviewer'));
    const requestedPaper = query.get('paper');
    function openWorkspace() {
        if (trialMode && requestedReviewer) selectReviewer(requestedReviewer);
        state.index = startIndexForPaper(requestedPaper);
        if (canEdit() && !project) announceEditing();
        renderShell();
        renderScreening();
        if (canEdit() && !trialMode) restoreRepoConnection();
    }
    // The portable project has no file handles, network loaders or acceptance fixtures.
    // URL parameters may select a paper but cannot change that boundary.
    if (project) {
        fulltextManifest = Object.create(null);
        corpusIndex = Object.create(null);
        for (const paper of papers) {
            fulltextManifest[paper.id] = { src: 'embedded', version_id: paper.version_id };
            fullTextCache[paper.id] = paper.text;
            corpusIndex[paper.id] = { x: paper.text };
        }
        editMode = true;
        loadProjectReviews();
        return openWorkspace();
    }
    const requestedReview = query.get('review');
    loadCorpusIndex(); // background: ready by the time the user runs a corpus search
    loadAnalysisFields().then(function() { // background: the frozen AN_ vocabulary for the analysis step (FR-14)
        if (initialized) { refreshAssess(); refreshCorpusList(); }
    });
    if (requestedReview) {
        const root = document.getElementById('prisma-root');
        if (root) root.innerHTML = '<section class="pt-shell"><h2>Screening</h2>' +
            '<div class="pt-acceptance-status" role="status">Abnahmeansicht wird geladen&hellip;</div></section>';
        loadFulltextManifest().then(function() { if (initialized) refreshSourcePill(); });
        loadAcceptanceReview(requestedReview, requestedPaper);
        return;
    }
    // The first paint waits for the manifest and the served agent track: the manifest
    // decides whether editing is offered, the track which annotation a paper shows.
    Promise.all([loadFulltextManifest(), loadServedAgentTracks(), loadAssignment().then(loadPeerTracks), loadLocalServer()]).then(function() {
        // Trial and agent URLs explicitly select an authoring workflow. ?verify=1 is the
        // former verification entry and opens Bearbeiten where editing is available.
        // Ordinary links, including paper deep links and cached reviewer profiles,
        // confer no editing permission.
        editMode = trialMode || runActor === 'agent' ||
            (query.get('verify') === '1' && localEditingAvailable());
        openWorkspace();
        console.log('[PRISMA] initialized, ' + papers.length + ' papers, local editing ' + (localEditingAvailable() ? 'available' : 'unavailable'));
    });
};

function loadAcceptanceReview(slug, requestedPaper) {
    if (!/^[a-z0-9-]+$/.test(slug || '')) {
        renderShell();
        renderScreening();
        setSaveStatus('error', 'Ungültiger Abnahmefall.');
        renderData(document.getElementById('pt-data-inline'));
        return;
    }
    fetch('data/review-cases/' + slug + '.json').then(function(response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
    }).then(function(payload) {
        const check = validateReviewerPayload(payload);
        if (!check.ok) throw new Error(check.message);
        acceptanceMode = slug;
        state.reviewer = 'acceptance';
        state.reviewers.acceptance = normalizedReviewerDecisions(payload.decisions, 'acceptance');
        state.index = startIndexForPaper(requestedPaper);
        if (!state.reviewers.acceptance[papers[state.index] && papers[state.index].id])
            state.index = papers.findIndex(function(paper) { return !!state.reviewers.acceptance[paper.id]; });
        if (state.index < 0) throw new Error('keine bekannten Paper im Abnahmefall');
        renderShell();
        renderScreening();
    }).catch(function(error) {
        acceptanceMode = null;
        renderShell();
        renderScreening();
        setSaveStatus('error', 'Abnahmefall konnte nicht geladen werden: ' + (error.message || error));
        renderData(document.getElementById('pt-data-inline'));
    });
}

// Shell

// The live region sits outside every re-rendered container, so status changes are
// announced once instead of being lost with the replaced markup.
function renderShell() {
    const root = document.getElementById('prisma-root');
    if (!root) return;
    root.innerHTML = '<div class="pt-surface" id="pt-surface"></div>' +
        '<div class="pt-sr-only" id="pt-live" role="status" aria-live="polite"></div>';
}

let announceTimer = null;
function announce(message) {
    const live = document.getElementById('pt-live');
    if (!live || !message) return;
    live.textContent = '';
    clearTimeout(announceTimer);
    announceTimer = setTimeout(function() { live.textContent = message; }, 30);
}

function modeSwitchAvailable() {
    return !acceptanceMode && !trialMode && runActor !== 'agent' && localEditingAvailable();
}

// Workspace controls live at the top of the corpus column so the reading and
// assessment panes start directly below the site header. The published copy cannot
// edit, so it renders no switch at all.
function workspaceBarHtml() {
    let html = '';
    if (modeSwitchAvailable()) {
        html += '<div class="pt-wsbar-top"><div class="pt-mode-seg" role="group" aria-label="Arbeitsmodus">' +
            '<button class="pt-seg-btn pt-read-mode" id="pt-read-mode" type="button" aria-pressed="' + !canEdit() +
            '" data-tip="Korpus und bestehende Bewertungen lesen, ohne Änderungen zu schreiben.">Lesen</button>' +
            '<button class="pt-seg-btn pt-edit-mode" id="pt-edit-mode" type="button" aria-pressed="' + canEdit() +
            '" title="Bewerten und speichern. Ein ungespeicherter Entwurf bleibt beim Wechsel erhalten." data-tip="Bewerten und speichern. Ein ungespeicherter Entwurf bleibt beim Wechsel erhalten.">Bearbeiten</button>' +
            '</div></div>';
    }
    html += '<section class="pt-sync-inline" id="pt-data-inline" aria-label="Bearbeitung"></section>';
    return html;
}

function bindWorkspaceBar(container) {
    const toggle = container.querySelector('#pt-edit-mode');
    if (toggle) toggle.addEventListener('click', function() { if (!canEdit()) setEditMode(true); });
    const reader = container.querySelector('#pt-read-mode');
    if (reader) reader.addEventListener('click', function() { if (canEdit()) setEditMode(false); });
    renderData(container.querySelector('#pt-data-inline'));
}

let activeTipAnchor = null;
let tipUsedAt = null; // where a control was last used; outlives a redraw of the workspace

function restoreTipTitle(anchor) {
    if (!anchor) return;
    const saved = anchor.getAttribute('data-tip-title');
    if (saved !== null) {
        if (!anchor.hasAttribute('title')) anchor.setAttribute('title', saved);
        anchor.removeAttribute('data-tip-title');
    }
}

function hideWorkspaceTooltip() {
    restoreTipTitle(activeTipAnchor);
    activeTipAnchor = null;
    const tip = document.getElementById('pt-tooltip');
    if (tip) tip.hidden = true;
}

function bindWorkspaceTooltips(container) {
    if (!container || container.dataset.tipsBound === '1') return;
    container.dataset.tipsBound = '1';
    const SELECTOR = '[data-tip], .category-chip[title], .pt-save-btn[title], .pt-sync-identity[title], .pt-evid-snip[title], .pt-an-opt[title], .pt-save-mark[title], #pt-discard[title]';

    function ensureTipEl() {
        let tip = document.getElementById('pt-tooltip');
        if (!tip) {
            tip = document.createElement('div');
            tip.id = 'pt-tooltip';
            tip.className = 'pt-tooltip';
            tip.setAttribute('role', 'tooltip');
            tip.hidden = true;
            document.body.appendChild(tip);
        }
        return tip;
    }

    function showFor(anchor) {
        if (!anchor || !container.contains(anchor) || anchor.closest('#pt-pinmenu')) { hideWorkspaceTooltip(); return; }
        if (activeTipAnchor && activeTipAnchor !== anchor) restoreTipTitle(activeTipAnchor);
        if (anchor.hasAttribute('title')) {
            anchor.setAttribute('data-tip-title', anchor.getAttribute('title'));
            anchor.removeAttribute('title');
        }
        const raw = anchor.getAttribute('data-tip') || anchor.getAttribute('data-tip-title') || '';
        if (!raw) { hideWorkspaceTooltip(); return; }
        activeTipAnchor = anchor;
        const tip = ensureTipEl();
        if (anchor.classList.contains('category-chip') && anchor.dataset.cat && CAT_LABELS[anchor.dataset.cat]) {
            const cat = anchor.dataset.cat;
            tip.innerHTML = '<div class="tip-text"><strong>' + EC.escapeHtml(CAT_LABELS[cat]) + '</strong> — ' +
                EC.escapeHtml(CAT_DEFS[cat] || raw) +
                (anchor.classList.contains('pt-chip-expert') ? ' <em>(Expert:innen-Urteil, ohne Textbeleg)</em>' : '') + '</div>';
        } else {
            tip.innerHTML = '<div class="tip-text">' + EC.escapeHtml(raw) + '</div>';
        }
        tip.hidden = false;
        const rect = anchor.getBoundingClientRect();
        const box = tip.getBoundingClientRect();
        if (!rect.width && !rect.height) { tip.hidden = true; return; }
        let left, top;
        left = rect.left + rect.width / 2 - box.width / 2;
        top = rect.bottom + 8;
        if (top + box.height > window.innerHeight - 8) top = Math.max(8, rect.top - box.height - 8);
        if (left < 8) left = 8;
        if (left + box.width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - box.width - 8);
        if (top < 8) top = 8;
        tip.style.left = Math.round(left) + 'px';
        tip.style.top = Math.round(top) + 'px';
    }

    // Whoever used a control knows it. The control is drawn anew and gets focus and pointer again,
    // so its tip waits until the pointer or the focus moves on, or it would cover the row below.
    const use = function(e) { tipUsedAt = { x: e.clientX, y: e.clientY }; hideWorkspaceTooltip(); };
    container.addEventListener('mouseover', function(e) {
        if (tipUsedAt && Math.abs(tipUsedAt.x - e.clientX) < 2 && Math.abs(tipUsedAt.y - e.clientY) < 2) return;
        tipUsedAt = null;
        const anchor = e.target && e.target.closest ? e.target.closest(SELECTOR) : null;
        if (anchor) showFor(anchor);
    });
    container.addEventListener('mouseout', function(e) {
        if (!activeTipAnchor) return;
        const rel = e.relatedTarget;
        if (rel && activeTipAnchor.contains(rel)) return;
        hideWorkspaceTooltip();
    });
    container.addEventListener('focusin', function(e) {
        const anchor = e.target && e.target.closest ? e.target.closest(SELECTOR) : null;
        if (anchor && !tipUsedAt) showFor(anchor);
    });
    container.addEventListener('focusout', hideWorkspaceTooltip);
    container.addEventListener('pointerdown', use);
    container.addEventListener('click', use, true);
    // an opened help lies over the workspace, so it closes with the next step elsewhere
    const closeHelp = function(except) {
        document.querySelectorAll('.pt-help--float[open]').forEach(function(help) { if (!help.contains(except)) help.open = false; });
    };
    document.addEventListener('pointerdown', function(e) { closeHelp(e.target); });
    document.addEventListener('keydown', function(e) {
        if (e.key === 'Tab' || e.key.indexOf('Arrow') === 0) tipUsedAt = null;
        if (e.key === 'Escape') { hideWorkspaceTooltip(); closeHelp(null); }
    });
}

// Kept for the test hook and browser traces; PRISM has one surface.
function showSurface() {
    saveLocal();
    renderScreening();
}

function focusDataInline() {
    const inline = document.getElementById('pt-data-inline');
    const first = inline && inline.querySelector('#pt-reviewer-key, .pt-folder-action, .pt-change-folder');
    if (first && typeof first.focus === 'function') first.focus();
}

function surfaceEl() { return document.getElementById('pt-surface'); }

// URL state: the open paper and the list filters, so a reload or a shared link
// restores the same view. Other parameters (trial, actor, reviewer, review) stay.
function readFilterQuery(query) {
    const status = query.get('status');
    state.statusFilter = ['offen', 'erfasst', 'uneinig'].indexOf(status) !== -1 ? status : 'alle';
    const cats = String(state.statusFilter === 'offen' ? '' : (query.get('cats') || '')).split(',').filter(function(c) { return ALL_CATS.indexOf(c) !== -1; });
    state.catFilter = cats.filter(function(c, i) { return cats.indexOf(c) === i; });
    // checked against the assignment file when the filter is applied, which loads later
    state.assigneeFilter = assessedOnly() ? 'alle' : (normalizedReviewerKey(query.get('assignee')) || 'alle');
}

function syncUrl() {
    if (project && location.protocol === 'file:') return;
    if (!window.history || typeof window.history.replaceState !== 'function') return;
    let url;
    try { url = new URL(window.location.href); } catch (e) { return; }
    const paper = papers[state.index];
    if (paper && paper.id) url.searchParams.set('paper', paper.id);
    if (state.statusFilter !== 'alle' && statusFilterAvailable()) url.searchParams.set('status', state.statusFilter);
    else url.searchParams.delete('status');
    if (state.catFilter.length) url.searchParams.set('cats', state.catFilter.join(','));
    else url.searchParams.delete('cats');
    if (activeAssignee() !== 'alle') url.searchParams.set('assignee', activeAssignee());
    else url.searchParams.delete('assignee');
    const next = url.pathname + url.search + url.hash;
    if (next !== window.location.pathname + window.location.search + window.location.hash) {
        // another paper is a new history entry, so the browser's back button returns to
        // the previous one; a filter change replaces the current entry
        const shown = new URLSearchParams(window.location.search).get('paper');
        const push = !!(shown && paper && shown !== paper.id && typeof window.history.pushState === 'function');
        try { window.history[push ? 'pushState' : 'replaceState'](null, '', next); } catch (e) { /* sandboxed frames refuse it */ }
    }
}

function restoreFromUrl() {
    if (!initialized || acceptanceMode || !papers.length) return;
    const query = new URLSearchParams(window.location.search);
    readFilterQuery(query);
    const wanted = query.get('paper');
    const index = wanted ? papers.findIndex(function(p) { return p.id === wanted; }) : -1;
    if (index !== -1) state.index = index;
    closePinMenu();
    focusReadingOnRender = true;
    renderScreening();
}

// Decision helpers

function aiProposal(paper) {
    if (!paper || !paper.llm || !paper.llm.decision) return null;
    return { decision: paper.llm.decision, categories: paper.llm.all_categories || {}, reasoning: paper.llm.reasoning || '' };
}

function humanDecision(paper, persp) {
    persp = persp || state.reviewer;
    if (persp === SEED) {
        if (paper.human && paper.human.decision)
            return { decision: paper.human.decision, categories: paper.human.all_categories || {}, source: SEED };
        return null;
    }
    let d = state.reviewers[persp] && state.reviewers[persp][paper.id];
    return d ? { decision: d.decision, categories: d.categories || {}, reason: d.reason, source: persp } : null;
}

// Categories are three-level (nein/teilweise/ja = 0/1/2). A legacy boolean and the
// historical import strings coerce like their numbers; anything else is nein.
const CAT_STATE = ['nein', 'teilweise', 'ja'];
function catLevel(v) { return v === true || v === 2 || v === '2' ? 2 : (v === 1 || v === '1' ? 1 : 0); }
function dimLevel(keys, cats) {
    return keys.reduce(function(m, c) { const l = catLevel(cats[c]); return l > m ? l : m; }, 0);
}
function decCls(d) { return d === 'Include' ? 'include' : (d === 'Unclear' ? 'unclear' : 'exclude'); }

// The three levels map to a three-way derived decision: every group with a "ja" ->
// Include; every group at least "teilweise" but not all "ja" -> Unclear; any group entirely
// "nein" -> Exclude (ADR-024).
function deriveDecision(cats) {
    const least = Math.min.apply(null, CAT_GROUPS.map(function(group) { return dimLevel(group.cats, cats); }));
    return ['Exclude', 'Unclear', 'Include'][least];
}

// The human decision is binding (RAISE P1/P2); the AND-rule only derives a default.
// override flips the derived decision either way: Include->Exclude, or Exclude->Include,
// the latter requiring a recorded justification at commit (RAISE P3, ADR-023).
function finalDecisionOf(cats, override) {
    const derived = deriveDecision(cats);
    return override ? (derived === 'Include' ? 'Exclude' : 'Include') : derived;
}

function divergent(h, a) { return h && a && h.decision !== a.decision; }

// The consolidated round-one expert decision as a prefill (ADR-042). The binary
// categories map 1 to ja, 0 and null to nein. The decision is an independent fact and
// is taken over as it stands: where the derivation rule disagrees (expert Excludes
// with both groups set), the override records the deliberate deviation.
const EXPERT_OVERRIDE_REASON = 'Expert:innen-Entscheidung übernommen';
function expertAssessment(paper) {
    const h = paper && paper.human;
    if (!h || (h.decision !== 'Include' && h.decision !== 'Exclude')) return null;
    const cats = {};
    ALL_CATS.forEach(function(c) {
        const v = (h.all_categories || {})[c];
        if (v === 1 || v === true || v === '1') cats[c] = 2;
    });
    const override = finalDecisionOf(cats, false) !== h.decision;
    if (finalDecisionOf(cats, override) !== h.decision) return null;
    const basis = {};
    Object.keys(cats).forEach(function(c) { basis[c] = 'expert_assessment'; });
    return {
        categories: cats,
        decision: h.decision,
        override: override,
        reason: h.decision === 'Exclude' ? EXPERT_EXCLUSION_REASON : null,
        override_reason: override && h.decision === 'Include' ? EXPERT_OVERRIDE_REASON : null,
        evidence: {},
        evidence_basis: basis
    };
}

function abstractQuality(p) {
    let a = (p.abstract || '').trim();
    if (!a) return { ok: false, usable: false, note: 'Kein Abstract vorhanden; bitte die Volltextquelle prüfen.' };
    if (/National Bureau of Economic Research|Founded in 1920, the NBER|private, non-profit, non-partisan organization/i.test(a))
        return { ok: false, usable: false, note: 'Wirkt wie Verlags-Boilerplate (NBER), nicht das Paper-Abstract.' };
    if (a.length < 120) return { ok: false, usable: true, note: 'Sehr kurzes Abstract, evtl. unvollständig.' };
    return { ok: true, usable: true };
}

function abstractUsableForReading(p) {
    return !!(p && abstractQuality(p).usable);
}

// The initial paper is screenable when the currently known paper layer contains
// substantive text: a manifest-backed full text or a non-boilerplate abstract.
// A knowledge document is only the LLM reference layer and never qualifies here.
function isScreenable(p) {
    return !!(p && (hasFullText(p) || abstractQuality(p).ok));
}

// A link with list filters (an assignee's own link) opens on the first open paper of
// that list; without one in the list the whole corpus is searched.
function firstEntryIndex() {
    const listed = visibleRows().find(function(row) { return !isDone(row.paper) && isScreenable(row.paper); });
    if (listed) return listed.index;
    // With nothing open, the entry is the first paper of the list. A duplicate entry that the
    // list leaves out has no record of its own and would open as an unassessed paper.
    const first = visibleRows().find(function(row) { return isScreenable(row.paper); });
    if (first) return first.index;
    for (let i = 0; i < papers.length; i++) { if (isScreenable(papers[i])) return i; }
    return 0;
}

function startIndexForPaper(requestedPaper) {
    const requestedIndex = requestedPaper
        ? papers.findIndex(function(p) { return p.id === requestedPaper; })
        : -1;
    return requestedIndex === -1 ? firstEntryIndex() : requestedIndex;
}

function evidenceLayer(ev) {
    if (ev && ev.source_layer) return ev.source_layer;
    return ev && ev.origin === 'ai' ? 'llm_distillate' : 'paper';
}

function isPaperEvidence(ev) { return evidenceLayer(ev) === 'paper'; }

// Counts evidence from the verified paper layer only. Generated knowledge-distillate
// evidence is advisory and excluded from the binding count.
function evidenceCount(rec) {
    if (!rec || !rec.evidence) return 0;
    return ALL_CATS.reduce(function(s, c) {
        return s + (rec.evidence[c] || []).filter(isPaperEvidence).length;
    }, 0);
}

// Aggregation for the operator utilities. Agreement metrics were removed with
// ADR-017; computeFlow stays because the flow diagram needs the per-track counts.
function computeFlow(persp) {
    let f = { total: papers.length, aiScreened: 0, aiIncl: 0, aiUnclear: 0, aiExcl: 0,
              humanScreened: 0, humanIncl: 0, humanUnclear: 0, humanExcl: 0, humanReasons: {} };
    papers.forEach(function(p) {
        let a = aiProposal(p), h = persp ? humanDecision(p, persp) : null;
        if (a) {
            f.aiScreened++;
            if (a.decision === 'Include') f.aiIncl++;
            else if (a.decision === 'Unclear') f.aiUnclear++;
            else f.aiExcl++;
        }
        if (h && persp !== SEED) {
            const rec = state.reviewers[persp] && state.reviewers[persp][p.id];
            if (!recordRequirements(rec).ok) h = null;
        }
        if (h) {
            f.humanScreened++;
            if (h.decision === 'Include') f.humanIncl++;
            else if (h.decision === 'Unclear') f.humanUnclear++;
            else f.humanExcl++;
            if (h.decision === 'Exclude' && h.reason) f.humanReasons[h.reason] = (f.humanReasons[h.reason] || 0) + 1;
        }
    });
    return f;
}

// Subject of a paper (ADR-042, ADR-044): the annotation a paper currently carries, in the
// order own saved record > consolidated expert decision > none. Human reviewers see no AI
// pre-assessment, so neither the productive agent record nor the LLM assessment becomes a
// subject; the agent track stays loaded for comparison and diagnostics only. Agent runs
// and acceptance views see only their own track.

function referencesAllowed() { return runActor === 'human' && !trialMode && !acceptanceMode; }

function ownRecord(p) {
    if (!p || !state.reviewer || !state.reviewers[state.reviewer]) return null;
    return state.reviewers[state.reviewer][p.id] || null;
}

function paperSubject(p) {
    if (!p) return { kind: 'empty', record: null };
    const own = ownRecord(p);
    if (own) return { kind: 'own', record: own };
    if (referencesAllowed()) {
        const expert = expertAssessment(p);
        if (expert) return { kind: 'expert', record: expert };
    }
    return { kind: 'empty', record: null };
}

// Own work: an own saved record. Verification entries of earlier builds still load and
// project onto the agent track, but no longer count as screening (ADR-044).
function isCaptured(p) {
    return !!ownRecord(p) && !recordUnsaved(p);
}

// "Erfasst" in list, filter and counter: own work, a saved record of another human
// reviewer, or a decision of the consolidated expert assessment (the earlier Excel
// workflow), which the operator counts as done. The assignment splits the papers, so a
// paper another reviewer already assessed is not open for a second pass (operator
// decision of 6 November 2026). A portable project assigns nothing, so there only the own
// work counts. Papers with only an agent record or no assessment stay open.
function isDone(p) {
    return isCaptured(p) || !project && peerKeysFor(p).length > 0 || !!expertAssessment(p);
}

// The saved human judgements on a paper, the own one first. Unsaved work is no judgement yet.
function humanJudgements(p) {
    return (isCaptured(p) ? [{ key: '', label: 'Du', record: ownRecord(p) }] : []).concat(peerKeysFor(p).map(function(key) {
        return { key: key, label: peerTracks[key].label, record: peerTracks[key].records[p.id] };
    }));
}

// The assessments of others could steer the own one. They wait until it is saved or the
// reviewer asks for them, which holds until it is taken back or the page is reloaded.
let othersRequested = false;
function othersShown(p) { return othersRequested || !canEdit() || isCaptured(p); }
function shownPeerKeys(p) { return othersShown(p) ? peerKeysFor(p) : []; }
function machineComparison(p) { return project && project.comparison ? project.comparison[p.id] : null; }

function isDisputed(p) {
    const all = humanJudgements(p);
    return all.some(function(j) { return divergent(j.record, all[0].record); });
}

// The same decision can rest on different categories, which the list names without calling it a dispute.
function categoriesDiffer(p) {
    const all = humanJudgements(p);
    return all.some(function(j) {
        return ALL_CATS.some(function(c) { return levelsDiffer([judgedLevel(j.record, c, peerTracks[j.key]), judgedLevel(all[0].record, c, peerTracks[all[0].key])]); });
    });
}

function listState(p) {
    if (isCaptured(p)) return 'erfasst';
    if (!project && peerKeysFor(p).length) return 'peer';
    return paperSubject(p).kind === 'expert' ? 'expert' : 'none';
}

const LIST_STATE_LABELS = {
    erfasst: 'erfasst',
    peer: 'erfasst in einer anderen Bewertung',
    expert: 'erfasst, Expert:innen-Entscheidung',
    none: 'offen'
};

function statusLabel(st) { return LIST_STATE_LABELS[st] || 'offen'; }

// What the list shows and filters for a paper: every category with its level and whether the
// visible assessments differ on it. The categories of others wait as long as their columns do.
function listCategories(p) {
    const all = othersShown(p) ? humanJudgements(p) : [];
    const subject = paperSubject(p).record;
    if (!all.length && subject) all.push({ record: subject });
    return ALL_CATS.map(function(c) {
        const levels = all.map(function(j) { return judgedLevel(j.record, c, peerTracks[j.key]); });
        return { key: c, level: Math.max.apply(null, levels.concat(0)), split: levelsDiffer(levels) };
    }).filter(function(c) { return c.level > 0; });
}

function listCategoryText(c) { return CAT_LABELS[c.key] + (c.split ? ' (uneinig)' : c.level === 1 ? ' (teilweise)' : ''); }

// A full dot is an undisputed yes, a ring a partial or disputed one. The title names them.
function categoryDotsHtml(cats) {
    return cats.length ? ' <span class="pt-nav-cats" aria-hidden="true" title="' + EC.escapeHtml(cats.map(listCategoryText).join(', ')) + '">' + cats.map(function(c) {
        return '<span class="chip-dot' + (c.split || c.level === 1 ? ' is-ring' : '') + '" style="--chip-color:' + EC.escapeHtml(CAT_COLOR[c.key] || '') + '"></span>';
    }).join('') + '</span>' : '';
}

// The status filter separates done (own work or an expert decision) from open papers,
// which is meaningful in the read-only published copy as well.
function statusFilterAvailable() {
    return !acceptanceMode;
}

function matchesCategoryFilter(p) {
    // an open document has no annotation, so category chips are not offered under Offen
    if (!state.catFilter.length || (statusFilterAvailable() && state.statusFilter === 'offen')) return true;
    const cats = listCategories(p).map(function(c) { return c.key; });
    return state.catFilter.every(function(c) { return cats.indexOf(c) !== -1; });
}

function matchesStatusFilter(p, status) {
    if (status === 'erfasst') return isDone(p);
    if (status === 'offen') return !isDone(p);
    if (status === 'uneinig') return isDisputed(p);
    return true;
}

function duplicateWorkRank(p, index) {
    return [
        isDone(p) ? 0 : 1,
        (assignment && assignment.byPaper[p.id]) ? 0 : 1,
        p.is_preferred_version === false ? 1 : 0,
        p.doi ? 0 : 1,
        p.abstract ? 0 : 1,
        index
    ];
}

function isDuplicateWorkAlias(p) {
    if (!p || !p.work_id || isDone(p) || acceptanceMode) return false;
    const pIdx = papers.indexOf(p);
    const pRank = duplicateWorkRank(p, pIdx === -1 ? papers.length : pIdx);
    return papers.some(function(other, oIdx) {
        if (other === p || other.work_id !== p.work_id) return false;
        const oRank = duplicateWorkRank(other, oIdx);
        for (let i = 0; i < pRank.length; i++) {
            if (oRank[i] < pRank[i]) return true;
            if (oRank[i] > pRank[i]) return false;
        }
        return false;
    });
}

// Rows before the status filter: the corpus search (if any) and the category filter.
function baseRows() {
    let rows = papers.map(function(p, index) { return { paper: p, index: index, kind: '', count: 0 }; });
    if (acceptanceMode) rows = rows.filter(function(row) { return !!curDec()[row.paper.id]; });
    if (corpusQuery.trim() && corpusIndex) {
        rows = corpusSearchResults(corpusQuery);
        if (acceptanceMode) rows = rows.filter(function(row) { return !!curDec()[row.paper.id]; });
    }
    if (!acceptanceMode) {
        rows = rows.filter(function(row) { return !isDuplicateWorkAlias(row.paper); });
    }
    return rows.filter(function(row) { return matchesCategoryFilter(row.paper); });
}

// The assignee filter exists where the status filter does and an assignment file
// was loaded. A requested key the file does not declare falls back to all papers. The
// assignment splits the open papers, so under Erfasst the control would only count
// zeros; it is left out there and the filter does not apply. The same holds for Uneinig.
function assessedOnly() { return state.statusFilter === 'erfasst' || state.statusFilter === 'uneinig'; }

function assigneeFilterAvailable() {
    return statusFilterAvailable() && !!assignment && !assessedOnly();
}

function activeAssignee() {
    if (!assigneeFilterAvailable()) return 'alle';
    const key = state.assigneeFilter;
    return assignment.reviewers.some(function(r) { return r.key === key; }) ? key : 'alle';
}

function assigneeOf(p) {
    return assignment && p ? (assignment.byPaper[p.id] || null) : null;
}

function assigneeLabel(key) {
    const r = assignment && assignment.reviewers.find(function(x) { return x.key === key; });
    return r ? r.label : '';
}

function matchesAssigneeFilter(p, key) {
    return key === 'alle' || assigneeOf(p) === key;
}

// The reading basis a paper offers: 0 full text, 1 abstract only, 2 no paper text.
function textTier(p) {
    if (hasFullText(p)) return 0;
    return abstractUsableForReading(p) ? 1 : 2;
}

// The open list is the reviewers' work queue. Papers that can be read in full come
// first, so a session does not open on a paper without text; within a tier the corpus
// order stays. Search results keep their relevance order.
function tieredOrder() {
    return statusFilterAvailable() && state.statusFilter === 'offen' && !corpusQuery.trim() && !acceptanceMode && fulltextManifest !== null;
}

function rowOrder(paper, index) {
    return tieredOrder() ? textTier(paper) * papers.length + index : index;
}

function visibleRows() {
    const status = statusFilterAvailable() ? state.statusFilter : 'alle';
    const assignee = activeAssignee();
    const rows = baseRows().filter(function(row) {
        return matchesStatusFilter(row.paper, status) && matchesAssigneeFilter(row.paper, assignee);
    });
    if (tieredOrder()) rows.sort(function(a, b) { return rowOrder(a.paper, a.index) - rowOrder(b.paper, b.index); });
    return rows;
}

// Surface: Screening (read + search + pin evidence)

function renderScreening() {
    let el = surfaceEl(); if (!el) return;
    if (!papers.length) { el.innerHTML = '<p class="pt-empty">Keine Paper geladen.</p>'; return; }
    if (state.index < 0) state.index = 0;
    if (state.index >= papers.length) state.index = papers.length - 1;

    const p = papers[state.index];
    const paperChanged = renderedPaperId !== p.id;
    replacingEvidence = null;
    document.querySelectorAll('dialog.pt-annotations').forEach(el => el.remove());
    if (paperChanged) {
        annotationFilter = { owner: '', category: '' };
        state.readMode = 'full';
        renderedPaperId = p.id;
        railStep = 'assess';
    }
    if (canEdit()) work = draftFor(p);
    const oldList = document.getElementById('pt-corpus-list');
    const listScroll = oldList ? oldList.scrollTop : null;

    let html = '<div class="pt-ws pt-ws-screen">';
    html += corpusHtml();
    html += readingShellHtml(p);
    html += '<aside class="pt-rail" id="pt-assess-col" aria-label="Bewertung">' + railHtml(p) + '</aside>';
    html += '<div class="pt-pinmenu" id="pt-pinmenu" hidden></div>';
    html += '</div>';

    el.innerHTML = html;
    bindWorkspaceBar(el);
    bindWorkspaceTooltips(el);
    // the load starts first: it raises readingPending synchronously, so the save gate
    // that attachScreening evaluates sees this paper's load rather than the previous one
    loadReadingInto(p);
    attachScreening(p);
    const list = document.getElementById('pt-corpus-list');
    if (list) {
        if (listScroll !== null) list.scrollTop = listScroll;
        const active = list.querySelector('.pt-nav-item.active');
        if (active && typeof active.scrollIntoView === 'function') active.scrollIntoView({ block: paperChanged ? 'center' : 'nearest' });
    }
    syncUrl();

    // keyboard flow: after a paper switch (corpus pick, next-open), move focus to the
    // paper heading so the reader does not lose its place to document body (a11y).
    if (focusReadingOnRender) {
        focusReadingOnRender = false;
        const title = document.getElementById('pt-paper-title');
        if (title && typeof title.focus === 'function') title.focus({ preventScroll: true });
    }
}

// ---- left: corpus navigator with filters and full-text search ----

// The left column keeps the bar as a slot; the save action moved into the assessment
// dock beside the decision it writes.
function positionBarHtml() {
    return '<div class="pt-ws-bar"></div>';
}

// The one save action (ADR-029 as revised): a labelled button in the dock. The missing
// precondition stands in the dock hint, which the button names as its description.
function saveButtonHtml(p) {
    const gate = saveGate(p);
    const title = gate.ok ? gate.label : 'Speichern nicht möglich: ' + (gate.storage || gate.reasons[0] || gate.label);
    // not disabled: a click on an incomplete draft names what is missing and moves there
    return '<button class="pt-save-btn" id="pt-record" type="button" aria-keyshortcuts="Control+S" aria-describedby="pt-actions-hint" title="' +
        EC.escapeHtml(title + ' (Strg+S)') + '"' + (gate.ok ? '' : ' aria-disabled="true"') + '>Speichern</button>';
}

function dockHintText(p) {
    const gate = saveGate(p);
    const blocking = (gate.storage ? [gate.storage] : []).concat(gate.reasons);
    if (blocking.length) return blocking.join('. ');
    if (gate.ok && gate.mode === 'record' && runActor !== 'agent') {
        const record = workingDecisionRecord();
        const missing = excludeNeedsNoPin(record, !!(work && work.derivedFromExpert)) ? [] : paperEvidenceMissing(record.categories, record.evidence, record.evidence_basis);
        if (missing.length) return 'Optional: Textbeleg für ' + missing.map(function(c) { return CAT_LABELS[c]; }).join(', ') + ' im Text markieren oder Suchtreffer anheften';
    }
    return '';
}

function filtersHtml() {
    let h = '<div class="pt-list-filters">';
    const open = statusFilterAvailable() && state.statusFilter === 'offen';
    if (statusFilterAvailable()) {
        // Each count covers the base rows as narrowed by the select below it, so the
        // numbers of a combined selection add up.
        const base = baseRows();
        const assignee = activeAssignee();
        const counts = { alle: 0, offen: 0, erfasst: 0 };
        base.forEach(function(row) {
            if (!matchesAssigneeFilter(row.paper, assignee)) return;
            counts.alle++;
            if (isDone(row.paper)) counts.erfasst++; else counts.offen++;
        });
        h += '<div class="pt-seg-row"><div class="pt-status-seg" role="group" aria-label="Status, gezählt in Einträgen">';
        [
            ['alle', 'Alle', 'Alle Einträge des Korpus anzeigen'],
            ['offen', 'Offen', 'Noch zu bewertende Dokumente (Volltexte zuerst)'],
            ['erfasst', 'Erfasst', 'Bereits gespeicherte eigene Bewertungen und Expert:innen-Entscheidungen']
        ].forEach(function(item) {
            h += '<button type="button" class="pt-seg-btn" data-tip="' + item[2] + '" data-status="' + item[0] + '" aria-pressed="' + (state.statusFilter === item[0]) + '">' +
                item[1] + ' <span class="pt-seg-count">' + counts[item[0]] + '</span></button>';
        });
        // Offered only where reviewers disagree.
        const disputes = base.filter(function(row) { return isDisputed(row.paper); }).length;
        if (disputes || state.statusFilter === 'uneinig') h += '<button type="button" class="pt-seg-btn" data-status="uneinig" ' +
            'data-tip="Dokumente, zu denen gespeicherte Bewertungen verschieden entscheiden" aria-pressed="' + (state.statusFilter === 'uneinig') +
            '">Uneinig <span class="pt-seg-count">' + disputes + '</span></button>';
        // PRISM lists records, while other views can count publications.
        h += '</div>' + '<details class="pt-help pt-help--float"><summary aria-label="Zur Liste" title="Zur Liste">i</summary>' +
            '<p>' + (project ? '' : 'Gezählt werden Einträge. Eine Publikation, die mehrere Suchen gefunden haben, steht mehrfach in der Liste.<br><br>') +
            'Jeder Punkt ist eine Kategorie des Artikels. Ein Ring bedeutet, dass sie nur teilweise zutrifft oder die Bewertungen dazu verschieden sind.<br><br>' +
            'Uneinig zählt Artikel, zu denen die Entscheidungen verschieden sind.</p></details></div>';
        // Only open papers are assigned, so the select stands in the queue and while one is left.
        if (assigneeFilterAvailable() && (open || assignee !== 'alle')) {
            const statusRows = base.filter(function(row) { return matchesStatusFilter(row.paper, state.statusFilter); });
            const pairs = assignment.reviewers.map(function(r) {
                return [r.key, r.label, statusRows.filter(function(row) { return assigneeOf(row.paper) === r.key; }).length];
            });
            if (assignee !== 'alle' || pairs.some(function(pair) { return pair[2]; })) {
                h += filterSelectHtml('assignee', 'Zugeteilt an', 'Zugeteilt an alle', assignee === 'alle' ? '' : assignee,
                    pairs.map(function(pair) { return [pair[0], pair[1] + ' (' + pair[2] + ')']; }));
            }
        }
    }
    if (open) return h + '</div>';
    const pairs = ALL_CATS.map(function(c) { return [c, CAT_LABELS[c] || c]; });
    // A link may ask for several categories at once; the select then names them together.
    const chosen = state.catFilter.join(',');
    if (state.catFilter.length > 1) pairs.push([chosen, state.catFilter.map(function(c) { return CAT_LABELS[c] || c; }).join(' und ')]);
    return h + filterSelectHtml('category', 'Kategorie', 'Alle Kategorien', chosen, pairs) + '</div>';
}

function filterSelectHtml(name, label, all, value, pairs) {
    return '<select class="pt-filter-select" data-filter="' + name + '" aria-label="' + label + '"><option value="">' + all + '</option>' + pairs.map(function(pair) {
        return '<option value="' + EC.escapeHtml(pair[0]) + '"' + (pair[0] === value ? ' selected' : '') + '>' + EC.escapeHtml(pair[1]) + '</option>';
    }).join('') + '</select>';
}

function corpusHtml() {
    let h = '<aside class="pt-nav" aria-label="Dokumente"><div class="pt-nav-tools">' + workspaceBarHtml() + positionBarHtml() + '</div>';
    h += '<div class="pt-corpus-search"><input id="pt-corpus-q" type="search" aria-label="Korpus durchsuchen" placeholder="Korpus durchsuchen" value="' +
        EC.escapeHtml(corpusQuery) + '"></div>';
    h += filtersHtml();
    h += '<div class="pt-nav-list' + (corpusQuery.trim() ? ' is-searching' : '') + '" id="pt-corpus-list">' + corpusListHtml() + '</div></aside>';
    return h;
}

// The decision in words, and who took it where that is not the reviewer. Who decided how in
// a dispute stands in the comparison beside the text.
function listDecision(p) {
    const all = othersShown(p) ? humanJudgements(p) : [];
    if (all.length) return decisionLabel(all[0].record.decision) + (all[0].key ? ' (' + all.map(function(j) { return j.label; }).join(', ') + ')' : '') +
        (categoriesDiffer(p) ? ', Kategorien uneinig' : '');
    const subject = paperSubject(p);
    return subject.kind === 'expert' ? decisionLabel(subject.record.decision) + ' (Expert:innen)' : '';
}

// Only rows that differ from the finished state are marked: open, disputed and own work.
function listMarkHtml(p, st) {
    const mark = isDisputed(p) ? 'uneinig' : (st === 'none' || st === 'erfasst' ? st : '');
    return mark ? '<span class="pt-nav-mark pt-mark-' + mark + '" aria-hidden="true"></span>' : '';
}

function corpusListHtml() {
    const q = corpusQuery.trim();
    if (q && !corpusIndex) return '<p class="pt-muted pt-corpus-empty">Such-Index lädt…</p>';
    const rows = visibleRows();
    if (!rows.length) return '<p class="pt-muted pt-corpus-empty">' + (q
        ? 'Keine Treffer für &bdquo;' + EC.escapeHtml(corpusQuery) + '&ldquo;.'
        : 'Keine Dokumente in dieser Auswahl.') + '</p>';
    // the assignee shows only in the queue, while it is not narrowed to one of them
    const showAssignee = assigneeFilterAvailable() && state.statusFilter === 'offen' && activeAssignee() === 'alle';
    return rows.map(function(result, n) {
        const p = result.paper, i = result.index;
        const st = listState(p);
        const who = showAssignee ? assigneeLabel(assigneeOf(p)) : '';
        const decision = listDecision(p), disputed = isDisputed(p);
        const cats = listCategories(p);
        const badge = q ? '<span class="pt-hit-badge">' + EC.escapeHtml(result.kind === 'Text'
            ? result.count + ' Texttreffer' : result.kind) + '</span>' : '';
        const active = i === state.index;
        // one tab stop for the whole list: the open paper, else the first row; the arrow
        // keys move within the list (bindCorpusItems)
        const tabStop = active || (n === 0 && !rows.some(function(row) { return row.index === state.index; }));
        return '<button type="button" class="pt-nav-item' + (active ? ' active' : '') + '" data-i="' + i + '"' +
            (tabStop ? '' : ' tabindex="-1"') +
            (active ? ' aria-current="true"' : '') + ' data-state="' + st + '" data-match-kind="' + EC.escapeHtml(result.kind || '') + '">' +
            '<span class="pt-nav-text"><span class="pt-nav-t" title="' + EC.escapeHtml(p.title || '(ohne Titel)') + '">' + EC.escapeHtml(p.title || '(ohne Titel)') + '</span>' +
            '<span class="pt-nav-m">' + EC.escapeHtml(p.author_year || p.authors || 'Autor:in/Jahr unbekannt') +
            (who ? '<span class="pt-nav-assignee">, ' + EC.escapeHtml(who) + '</span>' : '') +
            (disputed ? ', Entscheidung uneinig' : (decision ? ', ' + EC.escapeHtml(decision) : '')) +
            (recordUnsaved(p) || drafts[draftKey(p.id)] && drafts[draftKey(p.id)].dirty ? '<span class="pt-nav-draft">, ' + (project && !recordUnsaved(p) && !unsaved[draftKey(p.id)] ? 'Entwurf' : 'nicht gespeichert') + '</span>' : '') +
            (fulltextManifest !== null && textTier(p) ? '<span class="pt-nav-textstate">, ' + (textTier(p) === 1 ? 'nur Abstract' : 'kein Papertext') + '</span>' : '') + categoryDotsHtml(cats) + '</span>' +
            (q && result.kind === 'DOI' && p.doi ? '<span class="pt-nav-id">DOI ' + EC.escapeHtml(p.doi) + '</span>' : '') +
            '</span>' + badge + listMarkHtml(p, st) +
            '<span class="pt-sr-only">, ' + statusLabel(st) + (who ? ', zugeteilt: ' + EC.escapeHtml(who) : '') + (cats.length ? ', ' + EC.escapeHtml(cats.map(listCategoryText).join(', ')) : '') + '</span>' +
            '</button>';
    }).join('');
}

function refreshCorpusList() {
    const list = document.getElementById('pt-corpus-list');
    if (list) {
        const scroll = list.scrollTop;
        list.innerHTML = corpusListHtml();
        list.scrollTop = scroll;
        bindCorpusItems();
        list.classList.toggle('is-searching', !!corpusQuery.trim());
    }
    const nav = document.querySelector('.pt-nav-tools .pt-ws-bar');
    if (nav) nav.outerHTML = positionBarHtml();
    const filters = document.querySelector('.pt-nav .pt-list-filters');
    if (filters) { filters.outerHTML = filtersHtml(); bindFilters(); }
    refreshNextButton();
}

function openPaper(index) {
    state.index = index;
    focusReadingOnRender = true;
    renderScreening();
}

function bindCorpusItems() {
    const list = document.getElementById('pt-corpus-list'); if (!list) return;
    list.onkeydown = function(e) {
        const items = Array.prototype.slice.call(list.querySelectorAll('.pt-nav-item'));
        const at = items.indexOf(document.activeElement);
        if (at === -1) return;
        const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        const next = items[Math.max(0, Math.min(items.length - 1, to))];
        items.forEach(function(item) { item.tabIndex = item === next ? 0 : -1; });
        next.focus();
    };
    list.querySelectorAll('.pt-nav-item').forEach(function(btn) {
        btn.addEventListener('click', function() {
            pendingInText = corpusQuery.trim() && btn.dataset.matchKind === 'Text' ? corpusQuery.trim() : null;
            openPaper(parseInt(btn.dataset.i, 10));
        });
    });
}

function bindFilters() {
    const filters = document.querySelector('.pt-nav .pt-list-filters'); if (!filters) return;
    filters.querySelectorAll('[data-status]').forEach(function(btn) {
        btn.addEventListener('click', function() {
            state.statusFilter = btn.dataset.status;
            if (state.statusFilter === 'offen') state.catFilter = [];
            // the hidden assignee filter is cleared, so the counts stay true for what a
            // click on them shows
            if (state.statusFilter !== 'offen') state.assigneeFilter = 'alle';
            refreshCorpusList();
            syncUrl();
            // the dispute button changes what it leads to and keeps the focus all the same
            const again = document.querySelector('.pt-nav [data-status="' + state.statusFilter + '"]');
            if (again) again.focus();
        });
    });
    const redrawn = function(name) {
        const again = document.querySelector('.pt-nav [data-filter="' + name + '"]');
        if (again) again.focus();
    };
    const assignee = filters.querySelector('[data-filter="assignee"]');
    if (assignee) assignee.addEventListener('change', function() {
        state.assigneeFilter = assignee.value || 'alle';
        const rows = visibleRows();
        if (rows.length && !rows.some(function(r) { return r.index === state.index; })) {
            state.index = rows[0].index;
            renderScreening();
        } else {
            refreshCorpusList();
            syncUrl();
        }
        redrawn('assignee');
    });
    const category = filters.querySelector('[data-filter="category"]');
    if (category) category.addEventListener('change', function() {
        state.catFilter = category.value ? category.value.split(',') : [];
        refreshCorpusList();
        syncUrl();
        redrawn('category');
    });
}

// ---- center: reading column (full text + in-text search) ----

// The source mark appears only when the Paper layer is not a full text.
function sourceMarkHtml(p) {
    if (hasFullText(p)) return '';
    return '<div class="pt-source-mark"><dt>Textbasis</dt><dd>' +
        (abstractUsableForReading(p) ? 'Metadaten-Abstract' : 'kein Papertext') + '</dd></div>';
}

// Kept as the test seam for the source state: an empty string means full text.
function sourcePillHtml(p) {
    const mark = sourceMarkHtml(p);
    return mark ? '<span class="pt-source-state">' + (abstractUsableForReading(p) ? 'Metadaten-Abstract' : 'kein Papertext') + '</span>' : '';
}

// The first paint can precede the full-text manifest in the acceptance view; once it
// resolves, the mark of the open paper is corrected in place.
function refreshSourcePill() {
    const meta = document.querySelector('.pt-paper-metadata');
    if (!meta || !papers.length) return;
    const old = meta.querySelector('.pt-source-mark');
    if (old) old.remove();
    const mark = sourceMarkHtml(papers[state.index]);
    if (mark) meta.insertAdjacentHTML('beforeend', mark);
}

function normalizedDoi(raw) {
    return String(raw || '').trim()
        .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
        .replace(/^doi:\s*/i, '');
}

function doiHref(raw) {
    const doi = normalizedDoi(raw);
    return doi ? 'https://doi.org/' + doi.split('/').map(encodeURIComponent).join('/') : '';
}

// Publication version and peer review appear only where they change how the text is
// read: a non-preferred version and a missing or pending review are flagged.
function versionMetaHtml(p) {
    let h = '';
    if (p.version_type && p.version_type !== 'unknown' && p.version_type !== 'version_of_record')
        h += '<div><dt>Fassung</dt><dd>' + EC.escapeHtml(versionLabel(p.version_type)) + '</dd></div>';
    if (p.preferred_version_id && p.is_preferred_version === false)
        h += '<div class="pt-meta-warn"><dt>Hinweis</dt><dd>nicht die bevorzugte Fassung</dd></div>';
    if (p.peer_review_status === 'peer_reviewed')
        h += '<div><dt>Begutachtung</dt><dd>' + EC.escapeHtml(peerReviewLabel(p.peer_review_status)) + '</dd></div>';
    else if (p.peer_review_status === 'under_review' || p.peer_review_status === 'not_peer_reviewed')
        h += '<div class="pt-meta-warn"><dt>Begutachtung</dt><dd>' + EC.escapeHtml(peerReviewLabel(p.peer_review_status)) + '</dd></div>';
    return h;
}

const SEARCH_TERMS_KEY = FORMAT + '-search-terms/0.1';
let inTextCatalogOpen = false;
let selectedTermCat = '';
let inTextAcOpen = false;
let inTextAcIndex = -1;

function readSearchTerms() {
    try {
        const raw = window.localStorage.getItem(storageKey(SEARCH_TERMS_KEY));
        const parsed = raw ? JSON.parse(raw) : null;
        return {
            history: parsed && Array.isArray(parsed.history)
                ? parsed.history.filter(function(x) { return typeof x === 'string' && x.trim().length >= 2; }) : [],
            custom: parsed && Array.isArray(parsed.custom)
                ? parsed.custom.filter(function(x) { return x && typeof x.term === 'string' && x.term.trim().length >= 2; }) : []
        };
    } catch (e) {
        return { history: [], custom: [] };
    }
}

function writeSearchTerms(store) {
    try {
        window.localStorage.setItem(storageKey(SEARCH_TERMS_KEY), JSON.stringify(store));
    } catch (e) {}
}

function rememberSearchTerm(term, cat) {
    const clean = String(term || '').trim();
    if (clean.length < 2) return false;
    const store = readSearchTerms();
    const lower = clean.toLowerCase();
    store.history = [clean].concat(store.history.filter(function(x) { return x.toLowerCase() !== lower; })).slice(0, 24);
    if (cat) {
        store.custom = [{ term: clean, cat: cat }].concat(store.custom.filter(function(x) {
            return !(x.term.toLowerCase() === lower && x.cat === cat);
        })).slice(0, 40);
    }
    writeSearchTerms(store);
    return true;
}

function removeSearchTerm(term, cat) {
    const lower = String(term || '').trim().toLowerCase();
    const store = readSearchTerms();
    if (cat) {
        store.custom = store.custom.filter(function(x) { return !(x.term.toLowerCase() === lower && x.cat === cat); });
    } else {
        store.history = store.history.filter(function(x) { return x.toLowerCase() !== lower; });
    }
    writeSearchTerms(store);
}

function allSearchCatalogEntries() {
    const store = readSearchTerms();
    const seen = {};
    const out = [];
    store.custom.forEach(function(item) {
        const key = (item.cat || 'Allgemein') + ':' + item.term.toLowerCase();
        if (seen[key]) return;
        seen[key] = true;
        out.push({ term: item.term, cat: item.cat || 'Allgemein', custom: true });
    });
    ALL_CATS.forEach(function(cat) {
        ((project ? project.terms : HOST.terms || {})[cat] || []).forEach(function(term) {
            const key = cat + ':' + term.toLowerCase();
            if (seen[key]) return;
            seen[key] = true;
            out.push({ term: term, cat: cat, custom: false });
        });
    });
    return out;
}

function searchSuggestionsFor(query, docPlainText) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const lowerText = String(docPlainText || '').toLowerCase();
    const store = readSearchTerms();
    const entries = allSearchCatalogEntries();
    const seen = {};
    const list = [];
    store.history.forEach(function(term) {
        const lower = term.toLowerCase();
        if (seen[lower] || lower === q || lower.indexOf(q) === -1) return;
        seen[lower] = true;
        const linked = entries.find(function(e) { return e.term.toLowerCase() === lower; });
        const hits = lowerText ? countOcc(lowerText, lower) : 0;
        list.push({
            term: term,
            cat: linked ? linked.cat : '',
            catLabel: linked ? (CAT_LABELS[linked.cat] || linked.cat) : 'Zuletzt gesucht',
            hits: hits,
            starts: lower.indexOf(q) === 0
        });
    });
    entries.forEach(function(entry) {
        const lower = entry.term.toLowerCase();
        if (seen[lower] || lower === q || lower.indexOf(q) === -1) return;
        seen[lower] = true;
        const hits = lowerText ? countOcc(lowerText, lower) : 0;
        list.push({
            term: entry.term,
            cat: entry.cat,
            catLabel: (CAT_LABELS[entry.cat] || entry.cat) + (entry.custom ? ' · eigener Begriff' : ''),
            hits: hits,
            starts: lower.indexOf(q) === 0
        });
    });
    list.sort(function(a, b) {
        if ((b.hits > 0) !== (a.hits > 0)) return b.hits > 0 ? 1 : -1;
        if (b.starts !== a.starts) return b.starts ? 1 : -1;
        if (b.hits !== a.hits) return b.hits - a.hits;
        return a.term.localeCompare(b.term);
    });
    return list.slice(0, 6);
}

function highlightMatchHtml(term, query) {
    const q = String(query || '').trim();
    if (!q) return EC.escapeHtml(term);
    const idx = term.toLowerCase().indexOf(q.toLowerCase());
    if (idx === -1) return EC.escapeHtml(term);
    return EC.escapeHtml(term.slice(0, idx)) +
        '<mark class="pt-ac-match">' + EC.escapeHtml(term.slice(idx, idx + q.length)) + '</mark>' +
        EC.escapeHtml(term.slice(idx + q.length));
}

function renderInTextAc(query) {
    const ac = document.getElementById('pt-intext-ac');
    if (!ac) return;
    const clean = String(query || '').trim();
    if (!inTextAcOpen || clean.length < 1) {
        ac.hidden = true;
        ac.innerHTML = '';
        inTextAcIndex = -1;
        return;
    }
    const doc = document.getElementById('pt-doc');
    const plain = doc && docHtmlCurrent ? (doc.textContent || '') : '';
    const suggestions = searchSuggestionsFor(clean, plain);
    if (!suggestions.length) {
        ac.hidden = true;
        ac.innerHTML = '';
        inTextAcIndex = -1;
        return;
    }
    if (inTextAcIndex >= suggestions.length) inTextAcIndex = suggestions.length - 1;
    let h = '<div class="pt-ac-head"><span class="pt-ac-title">Vorschläge aus Kategorien &amp; Suchverlauf</span><span class="pt-ac-hint">Pfeiltasten / Klick</span></div>';
    h += '<div class="pt-ac-list">';
    suggestions.forEach(function(item, idx) {
        const color = CAT_COLOR[item.cat] || '';
        const dot = color
            ? '<span class="chip-dot" aria-hidden="true" style="--chip-color:' + EC.escapeHtml(color) + '"></span>'
            : '<span class="chip-dot pt-ac-dot-history" aria-hidden="true"></span>';
        h += '<button type="button" role="option" class="pt-ac-item' + (idx === inTextAcIndex ? ' is-active' : '') + (item.hits === 0 ? ' is-zero' : '') +
            '" aria-selected="' + (idx === inTextAcIndex ? 'true' : 'false') + '" data-ac-term="' + EC.escapeHtml(item.term) + '">' +
            dot +
            '<span class="pt-ac-term">' + highlightMatchHtml(item.term, clean) + '</span>' +
            '<span class="pt-ac-cat">' + EC.escapeHtml(item.catLabel) + '</span>' +
            '<span class="pt-ac-hits' + (item.hits > 0 ? ' has-hits' : '') + '">' + item.hits + ' im Text</span>' +
            '</button>';
    });
    h += '</div>';
    ac.innerHTML = h;
    ac.hidden = false;
    ac.querySelectorAll('.pt-ac-item[data-ac-term]').forEach(function(btn) {
        btn.addEventListener('mousedown', function(e) {
            e.preventDefault();
            const term = btn.dataset.acTerm || '';
            const box = document.getElementById('pt-intext');
            if (box) box.value = term;
            inTextAcOpen = false;
            renderInTextAc('');
            rememberSearchTerm(term);
            applyInText(term);
            refreshInTextQuick();
        });
    });
}

// A search stem such as "competenc" ends in an ellipsis where the text only has longer words.
function termLabel(term, lowerText) {
    const needle = term.toLowerCase();
    let at = lowerText.indexOf(needle);
    if (at === -1) return term;
    for (; at !== -1; at = lowerText.indexOf(needle, at + needle.length))
        if (!/\p{L}/u.test(lowerText.charAt(at + needle.length))) return term;
    return term + '…';
}

const QUICK_TERMS = 4; // what fits one line of the reading column

function quickChipHtml(term, cat, hits, isCustom, isHistory, lowerText) {
    const active = appliedInTextQuery && appliedInTextQuery.toLowerCase() === term.toLowerCase();
    const catLabel = CAT_LABELS[cat] || (cat === 'Allgemein' ? 'Allgemein' : (isHistory ? 'Zuletzt gesucht' : 'Begriff'));
    const color = CAT_COLOR[cat] || '';
    const styleAttr = color ? ' style="--chip-color:' + EC.escapeHtml(color) + '"' : '';
    const tip = catLabel + ': „' + term + '“ (' + hits + ' Treffer im Text)';
    let h = '<span class="pt-qchip-wrap' + (hits === 0 ? ' is-zero' : '') + (isCustom || isHistory ? ' has-del' : '') + '"' + styleAttr + '>';
    h += '<button type="button" class="pt-qchip' + (active ? ' active' : '') + (hits > 0 ? ' has-hits' : '') +
        '" data-search-term="' + EC.escapeHtml(term) + '" data-search-cat="' + EC.escapeHtml(cat || '') +
        '" aria-pressed="' + (active ? 'true' : 'false') + '" title="' + EC.escapeHtml(tip) + '"' + styleAttr + '>' +
        '<span class="pt-qchip-text">' + EC.escapeHtml(isCustom || isHistory ? term : termLabel(term, lowerText || '')) + '</span>' +
        '<span class="pt-qchip-count">' + hits + '</span></button>';
    if (isCustom || isHistory) {
        h += '<button type="button" class="pt-qchip-del" data-del-term="' + EC.escapeHtml(term) + '" data-del-cat="' +
            EC.escapeHtml(isCustom ? (cat || 'Allgemein') : '') + '" aria-label="Suchbegriff ' + EC.escapeHtml(term) + ' entfernen" title="Aus Liste entfernen">&times;</button>';
    }
    h += '</span>';
    return h;
}

function inTextQuickHtml(docPlainText) {
    const lowerText = String(docPlainText || '').toLowerCase();
    const store = readSearchTerms();
    const entries = allSearchCatalogEntries();
    const own = [], found = [];
    const seenQuick = {};
    // 1. Custom and recent history terms that occur in this text
    store.custom.forEach(function(item) {
        const lower = item.term.toLowerCase();
        if (seenQuick[lower]) return;
        const hits = lowerText ? countOcc(lowerText, lower) : 0;
        if (hits > 0) {
            seenQuick[lower] = true;
            own.push([item.term, item.cat || 'Allgemein', hits, true, false]);
        }
    });
    store.history.slice(0, 6).forEach(function(term) {
        const lower = term.toLowerCase();
        if (seenQuick[lower]) return;
        const hits = lowerText ? countOcc(lowerText, lower) : 0;
        const linked = entries.find(function(e) { return e.term.toLowerCase() === lower; });
        if (hits > 0) {
            seenQuick[lower] = true;
            own.push([term, linked ? linked.cat : '', hits, false, true]);
        }
    });
    // 2. Category terms that have hits in the active document
    entries.forEach(function(entry) {
        const lower = entry.term.toLowerCase();
        if (seenQuick[lower]) return;
        const hits = lowerText ? countOcc(lowerText, lower) : 0;
        if (hits > 0) {
            seenQuick[lower] = true;
            found.push([entry.term, entry.cat, hits, entry.custom, false]);
        }
    });

    let h = '<div class="pt-intext-hits" role="group" aria-label="Suchbegriffe im aktuellen Text">';
    // one line: own terms first, then the most frequent; the rest stands in the panel below
    found.sort(function(a, b) { return b[2] - a[2]; });
    const quick = own.concat(found).slice(0, QUICK_TERMS);
    h += quick.length ? quick.map(function(args) { return quickChipHtml.apply(null, args.concat(lowerText)); }).join('')
        : '<span class="pt-intext-qlabel">Keine Suchbegriffe im Text</span>';
    h += '<button type="button" class="pt-intext-cat-toggle' + (inTextCatalogOpen ? ' is-open' : '') + '" id="pt-intext-cat-toggle" aria-expanded="' + (inTextCatalogOpen ? 'true' : 'false') + '">' +
        '<span>Alle Suchbegriffe</span><i class="fas fa-chevron-' + (inTextCatalogOpen ? 'up' : 'down') + '" aria-hidden="true"></i></button>';
    h += '</div>';
    h += '<div class="pt-intext-cat-panel" id="pt-intext-cat-panel"' + (inTextCatalogOpen ? '' : ' hidden') + '>';
    h += '<div class="pt-intext-custom-bar" id="pt-term-bar"' + (String(appliedInTextQuery || '').length < 2 ? ' hidden' : '') + '>' +
        '<label for="pt-term-cat">„<span id="pt-term-new">' + EC.escapeHtml(appliedInTextQuery || '') + '</span>“ merken für</label>' +
        '<select id="pt-term-cat" class="pt-term-cat">' +
        ALL_CATS.map(function(c) {
            return '<option value="' + EC.escapeHtml(c) + '"' + (selectedTermCat === c ? ' selected' : '') + '>' +
                EC.escapeHtml(CAT_LABELS[c] || c) + '</option>';
        }).join('') +
        '<option value="Allgemein"' + (selectedTermCat === 'Allgemein' ? ' selected' : '') + '>Allgemein (übergreifend)</option>' +
        '</select>' +
        '<button type="button" class="pt-btn pt-btn-sm" id="pt-term-save">Merken</button>' +
        '</div>';
    h += '<div class="pt-intext-cat-grid">';
    if (store.history.length) {
        h += '<div class="pt-intext-cat-group"><span class="pt-intext-gname"><span class="chip-dot pt-qchip-dot-neutral" aria-hidden="true"></span>Zuletzt gesucht</span><div class="pt-intext-gchips">' +
            store.history.slice(0, 10).map(function(term) {
                const lower = term.toLowerCase();
                const hits = lowerText ? countOcc(lowerText, lower) : 0;
                const linked = entries.find(function(e) { return e.term.toLowerCase() === lower; });
                return quickChipHtml(term, linked ? linked.cat : '', hits, false, true, lowerText);
            }).join('') + '</div></div>';
    }
    // one column per category group, so the panel stays short
    CAT_GROUPS.map(function(group) { return group.cats; }).concat([['Allgemein']]).forEach(function(cats) {
        h += '<div class="pt-term-column">';
        cats.forEach(function(cat) {
        const catEntries = entries.filter(function(e) { return e.cat === cat; });
        if (!catEntries.length) return;
        const label = CAT_LABELS[cat] || 'Allgemein';
        const color = CAT_COLOR[cat] || '';
        const dot = color
            ? '<span class="chip-dot" aria-hidden="true" style="--chip-color:' + EC.escapeHtml(color) + '"></span>'
            : '<span class="chip-dot pt-qchip-dot-neutral" aria-hidden="true"></span>';
        h += '<div class="pt-intext-cat-group"><span class="pt-intext-gname">' + dot + EC.escapeHtml(label) + '</span><div class="pt-intext-gchips">' +
            catEntries.map(function(e) {
                const hits = lowerText ? countOcc(lowerText, e.term.toLowerCase()) : 0;
                return quickChipHtml(e.term, e.cat, hits, e.custom, false, lowerText);
            }).join('') + '</div></div>';
    });
        h += '</div>';
    });
    h += '</div></div>';
    return h;
}

function refreshInTextQuick() {
    const doc = document.getElementById('pt-doc');
    const quick = document.getElementById('pt-intext-quick');
    if (quick) {
        const plain = doc && docHtmlCurrent ? (doc.textContent || '') : '';
        quick.innerHTML = inTextQuickHtml(plain);
        bindInTextQuick(quick);
    }
}

function bindInTextQuick(quick) {
    if (!quick) return;
    quick.querySelectorAll('button').forEach(function(b) {
        b.addEventListener('mousedown', function(e) { e.preventDefault(); });
    });
    const catToggle = quick.querySelector('#pt-intext-cat-toggle');
    const catPanel = quick.querySelector('#pt-intext-cat-panel');
    if (catToggle && catPanel) {
        catToggle.addEventListener('click', function() {
            inTextAcOpen = false;
            renderInTextAc('');
            inTextCatalogOpen = !inTextCatalogOpen;
            catPanel.hidden = !inTextCatalogOpen;
            catToggle.classList.toggle('is-open', inTextCatalogOpen);
            catToggle.setAttribute('aria-expanded', inTextCatalogOpen ? 'true' : 'false');
            const icon = catToggle.querySelector('i');
            if (icon) icon.className = 'fas fa-chevron-' + (inTextCatalogOpen ? 'up' : 'down');
        });
    }
    const catSelect = quick.querySelector('#pt-term-cat');
    if (catSelect) catSelect.addEventListener('change', function() { selectedTermCat = catSelect.value; });
    const saveTermBtn = quick.querySelector('#pt-term-save');
    const saveCustomTerm = function() {
        const box = document.getElementById('pt-intext');
        const val = box ? box.value.trim() : '';
        const cat = (catSelect && catSelect.value) || selectedTermCat || ALL_CATS[0];
        if (val.length < 2) return;
        selectedTermCat = cat;
        inTextAcOpen = false;
        renderInTextAc('');
        rememberSearchTerm(val, cat);
        if (box) box.value = val;
        applyInText(val);
        refreshInTextQuick();
        if (box) box.focus();
    };
    if (saveTermBtn) saveTermBtn.addEventListener('click', saveCustomTerm);
    quick.querySelectorAll('.pt-qchip[data-search-term]').forEach(function(btn) {
        btn.addEventListener('click', function() {
            const term = btn.dataset.searchTerm || '';
            const box = document.getElementById('pt-intext');
            if (box) box.value = term;
            inTextAcOpen = false;
            renderInTextAc('');
            rememberSearchTerm(term);
            applyInText(term);
            refreshInTextQuick();
        });
    });
    quick.querySelectorAll('.pt-qchip-del[data-del-term]').forEach(function(btn) {
        btn.addEventListener('click', function(e) {
            e.stopPropagation();
            removeSearchTerm(btn.dataset.delTerm, btn.dataset.delCat || '');
            refreshInTextQuick();
            const box = document.getElementById('pt-intext');
            if (box) box.focus();
        });
    });
}

function readingShellHtml(p) {
    const authority = p.knowledge_authority || {};
    const layerNote = authority.status === 'preparation'
        ? 'LLM-Ausarbeitung, noch nicht geprüft, nicht der Papertext. Belege von hier zählen nicht als Paper-Beleg.'
        : 'LLM-Wissensdestillat, nicht der Papertext. Belege von hier zählen nicht als Paper-Beleg.';
    let h = '<div class="pt-read pt-read-screen">';
    h += '<div class="pt-paper-head">';
    h += '<h1 class="pt-paper-title" id="pt-paper-title" tabindex="-1">' + EC.escapeHtml(p.title || '(ohne Titel)') + '</h1>';
    const doi = normalizedDoi(p.doi);
    const sourceUrl = normalizedSourceUrl(p.url);
    h += '<dl class="pt-paper-metadata">' +
        '<div><dt>Autor:innen</dt><dd>' + EC.escapeHtml(authorDisplay(p)) + '</dd></div>' +
        (project && !(p.publication_year || p.year) ? '' : '<div><dt>Jahr</dt><dd>' + EC.escapeHtml(p.publication_year || p.year || 'nicht angegeben') + '</dd></div>') +
        (p.journal ? '<div><dt>Publikation</dt><dd>' + EC.escapeHtml(p.journal) + '</dd></div>' : '') +
        (doi ? '<div class="pt-meta-doi"><dt>DOI</dt><dd class="mono"><a class="pt-doi-link" href="' + EC.escapeHtml(doiHref(doi)) +
            '" target="_blank" rel="noopener noreferrer" title="DOI ' + EC.escapeHtml(doi) + ' öffnen">' + EC.escapeHtml(doi) + '</a></dd></div>' : '') +
        (sourceUrl ? '<div><dt>Quelle</dt><dd><a class="pt-source-link" href="' + EC.escapeHtml(sourceUrl) +
            '" target="_blank" rel="noopener noreferrer">Webseite öffnen</a></dd></div>' : '') +
        versionMetaHtml(p) + sourceMarkHtml(p) + '</dl>';
    h += '<div class="pt-layer-toggle" id="pt-layer-toggle" hidden>' +
        '<button type="button" class="pt-layer-btn active" data-mode="full" aria-pressed="true">Papertext</button>' +
        '<button type="button" class="pt-layer-btn" data-mode="ai" aria-pressed="false">LLM-Wissensdestillat</button>' +
        '</div></div>';
    h += '<article class="pt-reading-surface" id="pt-reading-surface" aria-label="Papertext"><div class="pt-read-inner">';
    h += '<div class="pt-intext-bar" id="pt-intext-bar" hidden>' +
        '<div class="pt-intext-box">' +
        '<div class="pt-intext-row">' +
        '<i class="fas fa-search pt-intext-icon" aria-hidden="true"></i>' +
        '<input id="pt-intext" type="search" autocomplete="off" spellcheck="false" aria-label="Im Text suchen" aria-keyshortcuts="Enter Shift+Enter" placeholder="Im Text suchen oder Suchbegriff anklicken…">' +
        '<span class="pt-intext-count" id="pt-intext-count" aria-hidden="true"></span>' +
        '<button type="button" class="pt-intext-nav" id="pt-intext-prev" aria-label="Vorheriger Treffer" hidden>&lsaquo;</button>' +
        '<button type="button" class="pt-intext-nav" id="pt-intext-next" aria-label="Nächster Treffer" hidden>&rsaquo;</button>' +
        (canEdit() ? '<button type="button" class="pt-btn pt-pin-hit" id="pt-pin-hit" disabled title="Treffer als Beleg einer Kategorie speichern" aria-describedby="pt-pin-help">Treffer anheften</button>' +
            '<span class="pt-sr-only" id="pt-pin-help">Heftet den aktuellen Treffer als Beleg an eine Kategorie. Eine markierte Textstelle lässt sich ebenso anheften. ' +
            'Ein Paper-Beleg setzt eine leere Kategorie auf teilweise.</span>' : '') +
        '</div>' +
        '<div class="pt-intext-ac" id="pt-intext-ac" role="listbox" aria-label="Passende Begriffe" hidden></div>' +
        '<div class="pt-intext-quick" id="pt-intext-quick">' + inTextQuickHtml('') + '</div>' +
        '</div>' +
        // stays in view with the search, since passages without a place in the text are named here
        '<div class="pt-anno-tools" id="pt-annotations" hidden></div></div>';
    h += '<div class="pt-layer-band" id="pt-layer-band" hidden>' + EC.escapeHtml(layerNote) + '</div>';
    h += '<div class="pt-doc' + (project && project.excerpts ? ' pt-doc--excerpts' : '') + '" id="pt-doc"><p class="pt-muted">Text lädt…</p></div>';
    h += '</div></article></div>';
    return h;
}

// Two epistemic layers by source (M3, ADR-016): the Paper layer is the original Docling
// full text or the abstract; the LLM knowledge distillate comes from the knowledge document.
function loadReadingInto(p) {
    const my = ++readToken;
    readingPending = true;
    currentTextSource = 'none'; // nothing of this paper is shown until its response is applied
    // both fetch helpers swallow their own errors, so the rejection arm is unreachable
    // today; it stays because without it one throwing helper would leave readingPending
    // raised and block every commit for the rest of the session
    Promise.all([fetchFullText(p), fetchPaperText(p)]).then(
        function(res) { applyReading(my, p, res[0], res[1]); },
        function() { applyReading(my, p, null, null); }
    );
}

// A blank line separates paragraphs and a line break inside one counts as a space. No other sign has
// a meaning, so a quotation is the wording of the source. scripts/build.mjs holds the same rule.
function plainParagraphs(text) {
    return text.replace(/\r\n?/g, '\n').replace(/^\s*\n|\n\s*$/g, '').split(/\n\s*\n/).map(function(block) { return block.replace(/\n/g, ' '); });
}

// Apply a reading response. A response whose token is no longer current belongs to a
// paper the reviewer has already left; it is dropped so a slow load can never paint
// over the paper opened later (out-of-order regression, pilot). Returns whether applied.
function applyReading(token, p, full, kdmd) {
    if (token !== readToken) return false;
    readingPending = false;
    docHtmlAi = kdmd ? renderMarkdown(splitDocLayers(kdmd).ai || '') : '';
    if (full && full.trim()) {
        docHtmlPaper = project ? plainParagraphs(full).map(function(text) { return '<p class="pt-doc-p">' + EC.escapeHtml(text) + '</p>'; }).join('')
            : renderMarkdown(paperBodyMarkdown(full, p), { paper: p });
        currentTextSource = 'raw';
    } else if (abstractUsableForReading(p)) {
        docHtmlPaper = '<p class="pt-doc-p">' + inlineMd(replaceGlyphNames(p.abstract)) + '</p>';
        currentTextSource = 'abstract';
    } else {
        docHtmlPaper = '';
        currentTextSource = 'none';
    }
    if (state.readMode === 'ai' && !referenceLayerAvailable()) state.readMode = 'full';
    updateLayerToggle();
    paintActiveLayer();
    docMarks = []; docMarkIdx = 0; appliedInTextQuery = '';
    if (pendingInText) {
        let box = document.getElementById('pt-intext');
        if (box) box.value = pendingInText;
        applyInText(pendingInText);
        pendingInText = null;
    }
    // the assessment and its save gate depend on the text source, so both are
    // re-evaluated once the text lands
    if (canEdit()) refreshAssess(); else refreshSaveGate();
    return true;
}

function referenceLayerAvailable() {
    const paper = papers[state.index];
    return !!(docHtmlAi && paper && (acceptanceMode || (runActor !== 'agent' && curDec()[paper.id])));
}

// Converted full texts often start with publisher front matter; the reading surface
// opens at the abstract, else at the first heading. Only the text scrolls, so the title
// and metadata stay in view and the front matter stays one scroll above.
const ABSTRACT_START = /^(?:abstract|a b s t r a c t|zusammenfassung|(?:executive )?summary)(?!\p{L})/iu;
function jumpToFirstHeading(doc) {
    const surface = doc.closest('.pt-reading-surface');
    if (!surface) return;
    window.setTimeout(function() {
        const headings = doc.querySelectorAll('h1, h2, h3');
        // a summary far into the text closes it and is no place to begin
        const abstract = Array.prototype.find.call(doc.querySelectorAll('h1, h2, h3, h4, p'), function(el) {
            return ABSTRACT_START.test(el.textContent.trim().replace(/\s+/g, ' ')) &&
                el.getBoundingClientRect().top - doc.getBoundingClientRect().top < doc.offsetHeight * 0.25;
        });
        const target = abstract || headings[0];
        if (!target) return;
        const offset = target.getBoundingClientRect().top - surface.getBoundingClientRect().top + surface.scrollTop;
        // short front matter stays in view; only a preamble longer than the pane is skipped
        if (!abstract && offset < surface.clientHeight * 0.8) return;
        const bar = surface.querySelector('.pt-intext-bar');
        surface.scrollTop = Math.max(0, offset - (bar ? bar.getBoundingClientRect().height + 12 : 12));
    }, 0);
}

function activeLayerHtml() { return state.readMode === 'ai' && referenceLayerAvailable() ? docHtmlAi : docHtmlPaper; }

function paintActiveLayer() {
    let d = document.getElementById('pt-doc'); if (!d) return;
    docHtmlCurrent = activeLayerHtml();
    if (state.readMode === 'full') jumpToFirstHeading(d);
    const paper = papers[state.index];
    d.innerHTML = docHtmlCurrent || '<p class="pt-notext">Kein Papertext geladen.' +
        (paper && normalizedSourceUrl(paper.url) ? ' Quelle über „Webseite öffnen“ prüfen.' : '') + '</p>';
    // search and pinning exist only where there is text to search
    const bar = document.getElementById('pt-intext-bar');
    if (bar) bar.hidden = !docHtmlCurrent;
    if (docHtmlCurrent) refreshInTextQuick();
    refreshAnnotations();
    const band = document.getElementById('pt-layer-band');
    if (band) band.hidden = !(state.readMode === 'ai' && docHtmlAi);
}

function updateLayerToggle() {
    const tg = document.getElementById('pt-layer-toggle');
    if (tg) tg.hidden = !referenceLayerAvailable();
    document.querySelectorAll('.pt-layer-btn').forEach(function(b) {
        b.classList.toggle('active', b.dataset.mode === state.readMode);
        b.setAttribute('aria-pressed', b.dataset.mode === state.readMode ? 'true' : 'false');
    });
}

function setReadMode(mode) {
    if (mode === 'ai' && !referenceLayerAvailable()) return;
    if (mode !== 'ai') mode = 'full';
    replacingEvidence = null;
    state.readMode = mode; saveLocal();
    updateLayerToggle();
    paintActiveLayer();
    docMarks = []; docMarkIdx = 0;
    let box = document.getElementById('pt-intext');
    let cnt = document.getElementById('pt-intext-count');
    if (box && box.value.trim()) applyInText(box.value);
    else if (cnt) cnt.textContent = '';
    let pinBtn = document.getElementById('pt-pin-hit');
    if (pinBtn && (!box || !box.value.trim())) pinBtn.disabled = true;
}

function applyInText(q) {
    let doc = document.getElementById('pt-doc'); if (!doc || !docHtmlCurrent) return;
    doc.innerHTML = docHtmlCurrent;
    docMarks = []; docMarkIdx = 0;
    let cnt = document.getElementById('pt-intext-count');
    let pinBtn = document.getElementById('pt-pin-hit');
    const stepBtns = ['pt-intext-prev', 'pt-intext-next'].map(function(id) { return document.getElementById(id); }).filter(Boolean);
    // the arrows appear only when there is more than one hit to step between
    const setStepping = function(on) { stepBtns.forEach(function(b) { b.hidden = !on; }); };
    q = (q || '').trim();
    appliedInTextQuery = q;
    document.querySelectorAll('#pt-intext-quick .pt-qchip[data-search-term]').forEach(function(btn) {
        const match = q.length >= 2 && (btn.dataset.searchTerm || '').toLowerCase() === q.toLowerCase();
        btn.classList.toggle('active', match);
        btn.setAttribute('aria-pressed', match ? 'true' : 'false');
    });
    const termNew = document.getElementById('pt-term-new');
    if (termNew) { termNew.textContent = q; document.getElementById('pt-term-bar').hidden = q.length < 2; }
    if (q.length < 2) { if (cnt) cnt.textContent = ''; if (pinBtn) pinBtn.disabled = true; setStepping(false); refreshAnnotations(); return; }
    const ql = q.toLowerCase();
    const walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT, null);
    let nodes = [], n;
    while ((n = walker.nextNode())) nodes.push(n);
    nodes.forEach(function(node) {
        let text = node.nodeValue, lower = text.toLowerCase();
        if (lower.indexOf(ql) === -1) return;
        let frag = document.createDocumentFragment(), pos = 0, idx;
        while ((idx = lower.indexOf(ql, pos)) !== -1) {
            if (idx > pos) frag.appendChild(document.createTextNode(text.slice(pos, idx)));
            const mk = document.createElement('mark'); mk.className = 'pt-hit'; mk.textContent = text.slice(idx, idx + ql.length);
            frag.appendChild(mk); docMarks.push(mk); pos = idx + ql.length;
        }
        if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
        node.parentNode.replaceChild(frag, node);
    });
    if (pinBtn) pinBtn.disabled = docMarks.length === 0;
    setStepping(docMarks.length > 1);
    refreshAnnotations();
    if (docMarks.length) setActiveMark(0);
    else {
        if (cnt) cnt.textContent = '0 Treffer';
        announce('0 Treffer');
    }
}

function setActiveMark(i) {
    if (!docMarks.length) return;
    docMarks.forEach(function(m) { m.classList.remove('active'); });
    docMarkIdx = (i + docMarks.length) % docMarks.length;
    let m = docMarks[docMarkIdx];
    m.classList.add('active');
    if (typeof m.scrollIntoView === 'function') m.scrollIntoView({ block: 'center' });
    const text = (docMarkIdx + 1) + ' von ' + docMarks.length;
    let cnt = document.getElementById('pt-intext-count');
    if (cnt) cnt.textContent = text;
    announce('Treffer ' + text);
}

// The snippet around a search hit is taken at the position of that hit. Looking the
// term up again would return its first occurrence in the paragraph instead.
function snippetAround(el, term) {
    const block = el && el.parentNode ? el.parentNode : null;
    if (!block) return term;
    const ctx = block.textContent || '';
    let at = -1;
    if (typeof document.createRange === 'function') {
        try {
            const range = document.createRange();
            range.setStart(block, 0);
            range.setEndBefore(el);
            at = range.toString().length;
        } catch (e) { at = -1; }
    }
    if (at < 0) at = ctx.toLowerCase().indexOf(String(term || '').toLowerCase());
    if (at < 0) return term;
    const hit = el.textContent || term;
    let start = Math.max(0, at - 90), end = Math.min(ctx.length, at + hit.length + 90);
    return (start > 0 ? '…' : '') + ctx.slice(start, end).trim() + (end < ctx.length ? '…' : '');
}

// ---- evidence pinning (FR-13) ----
// Source layer and acting reviewer are separate provenance dimensions. The legacy
// origin field is retained for existing files; source_layer is authoritative for
// new evidence. A paper pin starts an empty category at level 1 so evidence capture
// cannot silently assert that the category is central.
// Offsets are UTF-16 code units in the rendered layer, independent of inline markup.
function captureAnchor(doc, range) {
    if (!doc || !range) return null;
    if (range.nodeType === 1) {
        const hit = range;
        range = doc.ownerDocument.createRange();
        range.selectNodeContents(hit);
    }
    if (!range.startContainer || !doc.contains(range.startContainer) || !doc.contains(range.endContainer)) return null;
    const raw = range.toString();
    if (!raw.trim()) return null;
    const before = doc.ownerDocument.createRange();
    before.selectNodeContents(doc);
    before.setEnd(range.startContainer, range.startOffset);
    const start = before.toString().length + raw.length - raw.trimStart().length;
    const end = start + raw.trim().length;
    const text = doc.textContent;
    return { start, end, prefix: text.slice(Math.max(0, start - 40), start), suffix: text.slice(end, end + 40) };
}

// A selection that begins or ends inside a word takes in the whole word. Only the text of
// the same block counts, since the text of two blocks adjoins without a space.
const TEXT_BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, td, th, dt, dd, blockquote, .pt-doc';
function wholeWordRange(range) {
    const owner = range.startContainer.ownerDocument;
    const textNodes = function(root) {
        const walker = owner.createTreeWalker(root, 4), out = [];
        while (walker.nextNode()) out.push(walker.currentNode);
        return out;
    };
    const root = range.commonAncestorContainer;
    const parts = (root.nodeType === 3 ? [root] : textNodes(root)).filter(function(n) { return range.intersectsNode(n); }).map(function(n) {
        return { node: n, from: n === range.startContainer ? range.startOffset : 0, to: n === range.endContainer ? range.endOffset : n.length };
    }).filter(function(part) { return part.node.data.slice(part.from, part.to).trim(); });
    if (!parts.length) return range;
    const word = function(ch) { return /[\p{L}\p{N}\p{M}\u00ad]/u.test(ch || ''); };
    const edge = function(node, offset, step) {
        const block = node.parentElement.closest(TEXT_BLOCK);
        const nodes = textNodes(block).filter(function(n) { return n.parentElement.closest(TEXT_BLOCK) === block; });
        const text = nodes.map(function(n) { return n.data; }).join('');
        let at = offset;
        for (const n of nodes) { if (n === node) break; at += n.length; }
        while (word(text[at - 1]) && word(text[at])) at += step;
        for (const n of nodes) {
            if (at < n.length || at === n.length && step > 0) return [n, at];
            at -= n.length;
        }
        return [node, offset];
    };
    const first = parts[0], last = parts[parts.length - 1];
    const lead = first.node.data.slice(first.from, first.to), tail = last.node.data.slice(last.from, last.to);
    const start = edge(first.node, first.from + lead.length - lead.trimStart().length, -1);
    const end = edge(last.node, last.to - tail.length + tail.trimEnd().length, 1);
    const whole = owner.createRange();
    whole.setStart(start[0], start[1]);
    whole.setEnd(end[0], end[1]);
    return whole;
}

function resolveAnchor(doc, ev, text = doc.textContent) {
    const a = ev.anchor;
    if (a != null && (!Number.isSafeInteger(a.start) || a.start < 0 ||
        !Number.isSafeInteger(a.end) || a.end <= a.start || typeof a.prefix !== 'string' ||
        typeof a.suffix !== 'string' || a.prefix.length > 40 || a.suffix.length > 40)) return null;
    const stored = String(ev.snippet || ev.term || '').trim();
    // only wording that is not in the text as it stands can need the repair
    const worded = function(value) { return text.indexOf(value) !== -1 ? value : replaceGlyphNames(value); };
    const quote = worded(stored);
    // Search pins retain a longer display snippet around the actual hit.
    const term = String(ev.term || '').trim();
    const needle = a && a.end - a.start === term.length ? worded(term) : quote;
    // A quotation repaired here was anchored in the unrepaired text and is found by its words.
    const repaired = needle !== term && needle !== stored;
    if (!needle || (a && !repaired && needle.length !== a.end - a.start)) return null;
    const span = start => ({ start, end: start + needle.length });
    let pos = text.indexOf(needle);
    if (pos < 0) return null;
    if (text.indexOf(needle, pos + 1) < 0) return span(pos);
    if (!a || typeof a.prefix !== 'string' || typeof a.suffix !== 'string') return null;
    let best = null, score = 0;
    for (; pos !== -1; pos = text.indexOf(needle, pos + 1)) {
        const end = pos + needle.length;
        const left = a.prefix ? text.endsWith(a.prefix, pos) : pos === 0;
        const right = a.suffix ? text.startsWith(a.suffix, end) : end === text.length;
        if (left && right && pos === a.start && end === a.end) return span(pos);
        const points = Number(left) + Number(right);
        if (points > score) { best = span(pos); score = points; }
        else if (points === score) best = null;
    }
    return best;
}

const lastEvidencePaint = new WeakMap();

function paintEvidence(doc, items) {
    const resolved = new Set();
    if (!doc) return resolved;
    const text = doc.textContent;
    const edges = new Map();
    const signature = [];
    for (const item of items) {
        const span = resolveAnchor(doc, item.ev, text);
        if (!span) continue;
        resolved.add(item.id);
        signature.push([span.start, span.end, item.id, item.color, item.label]);
        for (const pos of [span.start, span.end]) {
            if (!edges.has(pos)) edges.set(pos, []);
            edges.get(pos).push(item);
        }
    }
    // Preserve focus and native selection on routine assessment refreshes.
    const previous = lastEvidencePaint.get(doc);
    const key = JSON.stringify(signature);
    const old = doc.querySelectorAll('mark.pt-annotation');
    if (previous && previous.key === key && previous.first === old[0] && old.length === previous.count) return resolved;
    old.forEach(mark => mark.replaceWith(...mark.childNodes));
    doc.normalize();
    const owner = doc.ownerDocument;
    const walker = owner.createTreeWalker(doc, 4); // SHOW_TEXT
    const points = [...edges.keys()].sort((a, b) => a - b);
    const active = new Set(), seen = new Set();
    let node = walker.nextNode(), base = 0, first, count = 0;
    // Visit disjoint segments between annotation boundaries. A search hit or
    // emphatic span can contain several segments and keeps its DOM identity.
    for (let i = 0; i + 1 < points.length; i++) {
        const start = points[i], end = points[i + 1];
        for (const item of edges.get(start)) {
            if (active.has(item)) active.delete(item);
            else active.add(item);
        }
        if (!active.size) continue;
        const group = [...active];
        const ids = group.map(item => item.id).join(' ');
        const colors = [...new Set(group.map(item => /^#[0-9a-f]{6}$/i.test(item.color) ? item.color : '#256c76'))];
        const label = group.map(item => item.label).join(', ');
        while (node && base < end) {
            if (base + node.length <= start) {
                base += node.length;
                node = walker.nextNode();
                continue;
            }
            if (base < start) { node = node.splitText(start - base); base = start; }
            if (base + node.length > end) node.splitText(end - base);
            const mark = owner.createElement('mark');
            mark.className = 'pt-annotation';
            mark.dataset.annotations = ids;
            mark.title = label;
            if (group.some(item => item.owner !== 'own')) mark.classList.add('pt-external-evidence');
            mark.setAttribute('role', 'button');
            mark.setAttribute('aria-label', label + ': ' + node.data);
            mark.tabIndex = seen.has(ids) ? -1 : 0;
            seen.add(ids);
            mark.style.backgroundColor = colors[0] + '30';
            mark.style.boxShadow = colors.map((c, j) => 'inset 0 -' + (j + 1) * 2 + 'px ' + c).join(',');
            base += node.length;
            node.replaceWith(mark);
            mark.append(node);
            if (!first) first = mark;
            count++;
            walker.currentNode = node;
            node = walker.nextNode();
        }
    }
    lastEvidencePaint.set(doc, { key, first, count });
    return resolved;
}

// The paper and the source layer must agree before matching a passage.
// An enclosing record identifies its owner, never a free-form field in a pin.
let annotationFilter = { owner: '', category: '' };
let annotationItems = [];
let replacingEvidence = null;
let annotationResolved = new Set();

function evidenceItems(paper, record, owner, name, editable, schema) {
    if (!record || (record.version_id && record.version_id !== paper.version_id) ||
        (record.work_id && record.work_id !== paper.work_id)) return [];
    const items = [];
    for (const [cat, pins] of Object.entries(record.evidence || {})) {
        const custom = schema && schema.find(c => c.key === cat);
        if (!Array.isArray(pins) || !(custom || ALL_CATS.includes(cat))) continue;
        const code = custom ? custom.label : CAT_LABELS[cat];
        const color = custom ? custom.color : CAT_COLOR[cat];
        pins.forEach((ev, index) => {
            if (!ev || typeof ev !== 'object' || !(ev.snippet || ev.term)) return;
            const source = ev.actor === 'agent' && owner === 'own' ? 'KI' : name;
            const time = stamp => stamp && Number.isFinite(Date.parse(stamp))
                ? new Date(stamp).toLocaleString('de-AT', {dateStyle:'short',timeStyle:'short'}) : '';
            const created = time(ev.ts), changed = time(ev.modified_at);
            const info = [source, created, changed && changed !== created && 'geändert ' + changed].filter(Boolean).join(', ');
            const matches = (!ev.version_id || ev.version_id === paper.version_id) &&
                (!ev.work_id || ev.work_id === paper.work_id) && (!ev.paper_id || ev.paper_id === paper.id) &&
                (!record.text_source || record.text_source === currentTextSource || !isPaperEvidence(ev));
            items.push({id: owner + ':' + cat + ':' + index, owner, name, cat, index, ev, code, color, info,
                label: code + ' (' + info + ')', editable, matches});
        });
    }
    return items;
}

function visibleEvidence(p, comparison) {
    const subject = paperSubject(p);
    const editable = railEditable(p, subject);
    const own = editable ? workingDecisionRecord() : subject.record;
    const label = project ? 'Ich' : state.reviewer || 'Eigene Bewertung';
    const items = evidenceItems(p, own, 'own', label, editable && !comparison);
    for (const key of shownPeerKeys(p)) {
        const peer = peerTracks[key];
        items.push(...evidenceItems(p, peer.records[p.id], 'peer-' + key, project ? peer.label : peer.label + ' (' + key + ')', false, peer.codes));
    }
    if (comparison) {
        // Only the separate read-only comparison can request machine annotations.
        if (project) {
            const evidence = {};
            const quotes = plainParagraphs(p.text);
            for (const [cat, indices] of Object.entries(machineComparison(p) || {})) {
                evidence[cat] = indices.map(i => ({snippet:quotes[i], source_layer:'paper'}));
            }
            items.push(...evidenceItems(p, {evidence}, 'machine', project.comparisonLabel || 'Maschinelle Codierung', false));
        } else if (ownRecord(p) && !canEdit() && runActor === 'human' && !acceptanceMode && !trialMode) {
            items.push(...evidenceItems(p, agentTrack.records[p.id], 'machine', 'KI (' + agentTrack.reviewer + ')', false));
        }
    }
    return items.filter(item => comparison ? isPaperEvidence(item.ev) :
        isPaperEvidence(item.ev) === (state.readMode !== 'ai'));
}

function annotationButton(parent, text, action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pt-btn';
    b.textContent = text;
    b.onclick = action;
    parent.append(b);
    return b;
}

function annotationDialog(title, wide = false) {
    const dialog = document.createElement('dialog');
    dialog.className = 'pt-annotations' + (wide ? ' pt-compare' : '');
    dialog.setAttribute('aria-label', title);
    const head = document.createElement('div');
    head.className = 'pt-anno-head';
    const heading = document.createElement('strong');
    heading.textContent = title;
    head.append(heading);
    annotationButton(head, 'Schließen', () => dialog.close());
    dialog.append(head);
    document.getElementById('prisma-root').append(dialog);
    dialog.onclose = () => dialog.remove();
    return dialog;
}

function filterAnnotations(host, items, filter, redraw, people = true) {
    function dropdown(field, label, pairs) {
        const options = new Map(pairs);
        if (!options.has(filter[field])) filter[field] = '';
        if (!options.size || (field === 'owner' && options.size === 1)) return;
        const select = document.createElement('select');
        select.setAttribute('aria-label', label);
        select.add(new Option(label, ''));
        for (const [id, text] of options) select.add(new Option(text, id));
        select.value = filter[field];
        select.onchange = () => { filter[field] = select.value; redraw(); };
        host.append(select);
    }
    if (people) dropdown('owner', 'Alle Bearbeitenden', items.map(i => [i.owner, i.name]));
    dropdown('category', 'Alle Kategorien', items.map(i => [i.code, i.code]));
}

function matchesFilter(item, filter) {
    return (!filter.owner || filter.owner === item.owner) && (!filter.category || filter.category === item.code);
}

function jumpEvidence(container, item) {
    const mark = Array.from(container.querySelectorAll('.pt-annotation')).find(node =>
        node.dataset.annotations.split(' ').includes(item.id));
    if (!mark) return;
    mark.scrollIntoView({block:'center'});
    mark.focus({preventScroll:true});
}

function bindMarks(doc, show) {
    function activate(event) {
        const mark = event.target.closest('mark.pt-annotation');
        if (!mark || replacingEvidence || !window.getSelection().isCollapsed || document.querySelector('#pt-pinmenu:not([hidden])')) return;
        event.preventDefault();
        event.stopPropagation();
        show(mark.dataset.annotations.split(' '));
    }
    doc.onclick = activate;
    doc.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') activate(e); };
}

function refreshAnnotations() {
    const doc = document.getElementById('pt-doc');
    const bar = document.getElementById('pt-annotations');
    const paper = papers[state.index];
    if (!bar || !doc || !paper || readingPending) return;
    if (replacingEvidence && work.evidence[replacingEvidence.cat]?.[replacingEvidence.index] !== replacingEvidence.ev) replacingEvidence = null;
    annotationItems = visibleEvidence(paper, false);
    bar.replaceChildren();
    const comparable = !replacingEvidence && state.readMode !== 'ai' && (project ? othersShown(paper) && (peerKeysFor(paper).length || machineComparison(paper)) :
        (!trialMode && !acceptanceMode && !canEdit() && runActor === 'human' && ownRecord(paper)));
    // The comparison filters by person itself, so the page then offers the codes only.
    if (comparable) annotationFilter.owner = '';
    if (replacingEvidence) {
        bar.textContent = 'Neue Textstelle für ' + replacingEvidence.code + ' markieren';
        annotationButton(bar, 'Abbrechen', () => { replacingEvidence = null; refreshAnnotations(); });
    } else filterAnnotations(bar, annotationItems, annotationFilter, draw, !comparable);
    const count = document.createElement('span');
    count.setAttribute('aria-live','polite');
    bar.append(count);
    if (comparable) annotationButton(bar, 'Textstellen vergleichen', () => compareAnnotations(paper));
    bar.hidden = !annotationItems.length && !bar.querySelector('button');
    function draw() {
        const shown = annotationItems.filter(item => matchesFilter(item, annotationFilter));
        annotationResolved = paintEvidence(doc, shown.filter(item => item.matches));
        const unresolved = shown.length - annotationResolved.size;
        count.textContent = unresolved || shown.length < annotationItems.length ? annotationResolved.size + ' von ' + annotationItems.length +
            ' Textstellen markiert' + (unresolved ? ', ' + unresolved + ' nicht eindeutig gefunden' : '') : '';
        document.querySelectorAll('#pt-assess-col [data-evidence]').forEach(row => {
            const item = annotationItems.find(i => i.id === row.dataset.evidence);
            const wrap = row.closest('li');
            if (wrap) wrap.hidden = !!item && !matchesFilter(item, annotationFilter);
            if (!item) {
                row.onclick = () => {
                    const [owner, cat, index] = row.dataset.evidence.split(':');
                    const ev = owner === 'own' && work?.evidence?.[cat]?.[index];
                    if (ev && !isPaperEvidence(ev) && referenceLayerAvailable()) setReadMode('ai');
                    else if (state.readMode === 'ai') setReadMode('full');
                    else { announce('Die Fundstelle ist in dieser Textfassung nicht verfügbar.'); return; }
                    const target = annotationItems.find(i => i.id === row.dataset.evidence);
                    if (target) jumpEvidence(doc,target);
                };
                return;
            }
            const filtered = !matchesFilter(item, annotationFilter);
            const located = annotationResolved.has(item.id) || filtered && item.matches && !!resolveAnchor(doc, item.ev, doc.textContent);
            row.title = item.label + (located ? '' : ' – Fundstelle nicht eindeutig');
            row.setAttribute('aria-label', row.title + ': ' + (item.ev.snippet || item.ev.term));
            row.onclick = () => {
                if (located && filtered) {
                    annotationFilter = { owner: '', category: '' };
                    refreshAnnotations();
                }
                if (located) jumpEvidence(doc,item);
                else showEvidence([item.id]);
            };
        });
    }
    draw();
    bindMarks(doc, showEvidence);
}

function showEvidence(ids) {
    const dialog = annotationDialog('Markierung');
    for (const item of annotationItems.filter(i => ids.includes(i.id))) {
        const row = document.createElement('section');
        const title = document.createElement('strong');
        title.textContent = item.code;
        const meta = document.createElement('small');
        meta.textContent = item.info;
        const quote = document.createElement('blockquote');
        quote.textContent = item.ev.snippet || item.ev.term;
        row.append(title, meta, quote);
        dialog.append(row);
        if (!annotationResolved.has(item.id)) {
            const warning = document.createElement('p');
            warning.textContent = 'Die Fundstelle ist in dieser Textfassung nicht eindeutig.';
            row.append(warning);
        }
        const rail = Array.from(document.querySelectorAll('#pt-assess-col [data-evidence]')).find(el => el.dataset.evidence === item.id);
        if (rail) annotationButton(row, 'Zum Beleg', () => {
            dialog.close();
            rail.scrollIntoView({block:'center'});
            rail.focus({preventScroll:true});
        });
        if (!item.editable) continue;
        annotationButton(row, 'Textstelle ändern', () => {
            dialog.close();
            replacingEvidence = item;
            refreshAnnotations();
            document.getElementById('pt-annotations').scrollIntoView({block:'center'});
        });
        const controls = document.createElement('div');
        const select = document.createElement('select');
        select.setAttribute('aria-label','Kategorie für ' + item.code);
        for (const cat of ALL_CATS) select.add(new Option(CAT_LABELS[cat], cat));
        select.value = item.cat;
        controls.append(select);
        row.append(controls);
        function recode(copy) {
            const cat = select.value;
            if (cat === item.cat || work.evidence[item.cat]?.[item.index] !== item.ev) return;
            const now = new Date().toISOString();
            const updated = {...item.ev, modified_at:now};
            if (copy) { updated.ts = now; delete updated.modified_at; }
            annotationFilter = { owner: '', category: '' };
            if (!work.evidence[cat]) work.evidence[cat] = [];
            work.evidence[cat].push(updated);
            if (isPaperEvidence(updated) && !catLevel(work.cats[cat])) work.cats[cat] = 1;
            dialog.close();
            if (!copy) unpinEvidence(item.cat, item.index);
            else { markDirty(); refreshAssess(); }
        }
        const move = annotationButton(controls, 'Kategorie ändern', () => recode(false));
        const add = annotationButton(controls, 'Zusätzlich codieren', () => recode(true));
        move.disabled = add.disabled = true;
        select.onchange = () => {
            move.disabled = add.disabled = select.value === item.cat ||
                (work.evidence[select.value] || []).some(e => e.snippet === item.ev.snippet &&
                    e.anchor?.start === item.ev.anchor?.start && e.anchor?.end === item.ev.anchor?.end);
        };
        annotationButton(row, 'Beleg entfernen', () => {
            if (work.evidence[item.cat]?.[item.index] !== item.ev) return;
            dialog.close();
            unpinEvidence(item.cat, item.index);
        }).classList.add('pt-remove-pin');
    }
    dialog.showModal();
}



// Separate, read-only view. Nothing loaded here enters the review cache or export.
function compareAnnotations(paper) {
    const dialog = annotationDialog('Textstellen vergleichen', true);
    const heading = document.createElement('h2');
    heading.textContent = paper.title;
    const filters = document.createElement('div');
    filters.className = 'pt-anno-tools';
    const panel = document.createElement('div');
    panel.className = 'pt-comparison';
    const doc = document.createElement('div');
    doc.className = 'pt-doc';
    doc.innerHTML = docHtmlPaper;
    const list = document.createElement('div');
    panel.append(doc, list);
    dialog.append(heading, filters, panel);
    const filter = {owner:'', category:''};
    let items = visibleEvidence(paper, true);
    function draw() {
        list.replaceChildren();
        const active = items.filter(i => matchesFilter(i, filter));
        const matched = paintEvidence(doc, active.filter(i => i.matches));
        const text = doc.textContent;
        const positions = new Map(active.map(i => [i, resolveAnchor(doc, i.ev, text)?.start ?? Infinity]));
        if (!active.length) list.textContent = 'Keine passenden Belege.';
        active.sort((a,b) => positions.get(a) - positions.get(b));
        for (const item of active) {
            const row = annotationButton(list, item.label, () => jumpEvidence(doc,item));
            row.dataset.ref = item.id;
            row.style.borderLeft = '4px solid ' + item.color;
            const quote = document.createElement('span');
            quote.textContent = (matched.has(item.id) ? '' : 'Fundstelle nicht eindeutig. ') + (item.ev.snippet || item.ev.term);
            row.append(quote);
            row.disabled = !matched.has(item.id);
        }
    }
    function refresh() {
        filters.replaceChildren();
        filterAnnotations(filters, items, filter, draw);
        draw();
    }
    bindMarks(doc, ids => {
        let first = null;
        for (const node of list.children) {
            const here = ids.includes(node.dataset.ref);
            node.classList.toggle('pt-selected-evidence',here);
            if (here && !first) first = node;
        }
        if (first) { first.scrollIntoView({block:'nearest'}); first.focus({preventScroll:true}); }
    });
    refresh();
    dialog.showModal();
}


function pinEvidence(cat, term, snippet, origin, anchor) {
    if (!canEdit() || ALL_CATS.indexOf(cat) === -1) return;
    origin = origin === 'ai' ? 'ai' : 'human';
    const sourceLayer = origin === 'ai' ? 'llm_distillate' : 'paper';
    term = (term || '').trim().slice(0, 80);
    snippet = (snippet || term).trim();
    if (!term) return;
    annotationFilter = { owner: '', category: '' };
    if (!work.evidence[cat]) work.evidence[cat] = [];
    if (anchor && work.evidence[cat].some(ev => ev.anchor?.start === anchor.start &&
            ev.anchor.end === anchor.end && evidenceLayer(ev) === sourceLayer && ev.snippet === snippet)) {
        // the passage can outlast its category, which marking it again assigns once more
        if (sourceLayer === 'paper' && !catLevel(work.cats[cat])) { work.cats[cat] = 1; markDirty(); refreshAssess(); return; }
        refreshAnnotations();
        return;
    }
    work.evidence[cat].push({
        term: term, snippet: snippet, ts: new Date().toISOString(), origin: origin,
        ...(anchor ? {anchor} : {}), ...(state.reviewer ? {reviewer: state.reviewer} : {}),
        source_layer: sourceLayer, actor: runActor,
        paper_id: papers[state.index] && papers[state.index].id,
        work_id: papers[state.index] && papers[state.index].work_id,
        version_id: papers[state.index] && papers[state.index].version_id
    });
    if (sourceLayer === 'paper' && catLevel(work.cats[cat]) === 0) work.cats[cat] = 1;
    markDirty();
    refreshAssess();
}

function unpinEvidence(cat, idx) {
    if (!canEdit()) return;
    if (work.evidence[cat]) {
        work.evidence[cat].splice(idx, 1);
        if (!work.evidence[cat].length) delete work.evidence[cat];
    }
    // teilweise exists only through a Paper pin; without one it falls back to off,
    // unless the level is the unchanged expert judgement
    const expertLevel = work.expertBasis && work.expertBasis[cat];
    if (catLevel(work.cats[cat]) === 1 && expertLevel !== 1 && !((work.evidence[cat] || []).some(isPaperEvidence))) delete work.cats[cat];
    markDirty();
    refreshAssess();
    focusCategory(cat);
}

// The control just used is gone after the redraw, so the focus goes to its category.
function focusCategory(cat) {
    const chip = document.querySelector('#pt-assess-col .category-chip[data-cat="' + cat + '"]');
    if (!chip) return;
    quietChip = chip; // its explanation would push away what the mouse is about to click next
    chip.focus({ preventScroll: true });
}
let quietChip = null;

// A category set at teilweise or ja needs a Paper Beleg. The one exception is a level
// taken over unchanged from the consolidated expert decision, recorded per category
// as evidence_basis expert_assessment (ADR-042).
function paperEvidenceMissing(cats, evidence, basis) {
    return ALL_CATS.filter(function(c) {
        if (catLevel((cats || {})[c]) === 0) return false;
        if (basis && (basis[c] === 'expert_assessment' || basis[c] === 'formal_exclusion')) return false;
        return !((evidence && evidence[c]) || []).some(isPaperEvidence);
    });
}

function excludeNeedsNoPin(record, seededFromExpert) {
    if (!record || record.decision !== 'Exclude') return false;
    if (seededFromExpert || record.reason === EXPERT_EXCLUSION_REASON) return false;
    return true;
}

// Human reviewers may save a decision without pinning text passages (pins stay optional and
// recommended via the dock hint); the AI agent track requires a paper-layer pin per set category.
function pinsRequiredForRecord(record, seededFromExpert) {
    if (!record || excludeNeedsNoPin(record, seededFromExpert)) return false;
    return record.actor === 'agent';
}

function recordRequirements(dec) {
    if (!dec) return { ok: false, missing: ['Entscheidung'] };
    const missing = (pinsRequiredForRecord(dec, derivedFromExpert(dec)) ? paperEvidenceMissing(dec.categories || {}, dec.evidence || {}, dec.evidence_basis) : [])
        .map(function(c) { return 'Paper-Beleg: ' + CAT_LABELS[c]; });
    // the formal basis holds only while the record is a formal exclusion
    if (!isFormalExclusion(dec) && Object.keys(dec.evidence_basis || {}).some(function(c) { return dec.evidence_basis[c] === 'formal_exclusion'; }))
        missing.push('Paper-Beleg nur bei formalem Ausschluss entbehrlich');
    if (dec.decision !== finalDecisionOf(dec.categories || {}, !!dec.override))
        missing.push('Entscheidung passt nicht zu Kategorien und Abweichung');
    if (dec.decision === 'Exclude' && !dec.reason) missing.push('Ausschlussgrund');
    if (dec.decision === 'Include' && dec.override && !String(dec.override_reason || '').trim())
        missing.push('Begründung der Abweichung');
    if (analysisRequired(dec))
        analysisRequirements(dec).missing.forEach(function(x) { missing.push(x); });
    return { ok: missing.length === 0, missing: missing };
}

// PRISM verification is an explicit, append-only layer on top of the binding
// screening decision. A legacy capture remains below AI-agent review until the
// governed projection records that activity. Ordinary screening never creates a
// lifecycle or scholarly authority by accident.
function isLifecycleState(value) { return LIFECYCLE_STATES.indexOf(value) !== -1; }

function recordSourceSummary(record) {
    const evidence = record && record.evidence ? record.evidence : {};
    const categories = Object.keys(evidence).filter(function(key) { return (evidence[key] || []).length; });
    const source = record && record.text_source ? record.text_source : 'unrecorded';
    return [{ source_id: source, categories: categories }];
}

function legacyProvenance(record) {
    const actorId = record && record.reviewer ? record.reviewer : null;
    const actorType = record && record.actor === 'agent' ? 'ai_agent' : 'person';
    const actors = actorId ? [{ id: actorId, type: actorType, roles: ['screening'] }] : [];
    return {
        annotation_id: null,
        annotation_type: 'legacy-migrated',
        activities: [{
            id: 'legacy-migration', type: 'legacy_migration', run_id: null,
            method: null, prompt: null, model: null,
            associated_actor_ids: actorId ? [actorId] : []
        }],
        actors: actors,
        used_sources: recordSourceSummary(record),
        derived_from: [],
        legacy_gap: 'Lauf, Prompt und Modell wurden für diesen vorbestehenden Record nicht vollständig überliefert.'
    };
}

function normalizeProvenance(record) {
    const fallback = legacyProvenance(record);
    const hasProvenance = !!(record && record.provenance && typeof record.provenance === 'object');
    const source = hasProvenance ? record.provenance : {};
    const rawActivities = Array.isArray(source.activities) ? source.activities : (source.activity ? [source.activity] : (hasProvenance ? [] : fallback.activities));
    const rawActors = Array.isArray(source.actors) ? source.actors : (hasProvenance ? [] : fallback.actors);
    return {
        annotation_id: Object.prototype.hasOwnProperty.call(source, 'annotation_id') ? source.annotation_id : fallback.annotation_id,
        annotation_type: source.annotation_type || fallback.annotation_type,
        activities: rawActivities.map(function(activity, index) {
            activity = activity || {};
            return {
                id: activity.id || ('legacy-activity-' + (index + 1)), type: activity.type || 'unspecified',
                run_id: activity.run_id || null, method: activity.method || null,
                prompt: activity.prompt || null, model: activity.model || null,
                associated_actor_ids: actorIds(activity.associated_actor_ids)
            };
        }),
        actors: rawActors.map(function(actor) {
            actor = actor || {};
            const type = ['person', 'ai_agent', 'software_agent'].indexOf(actor.type) !== -1 ? actor.type : 'person';
            return { id: String(actor.id || ''), type: type, roles: actorIds(actor.roles) };
        }).filter(function(actor) { return !!actor.id; }),
        used_sources: Array.isArray(source.used_sources) ? source.used_sources : (hasProvenance ? [] : fallback.used_sources),
        derived_from: Array.isArray(source.derived_from) ? source.derived_from : (hasProvenance ? [] : fallback.derived_from),
        legacy_gap: source.legacy_gap || (source.activity && source.activity.legacy_gap) || (!hasProvenance ? fallback.legacy_gap : null)
    };
}

function legacyBaseline(record) {
    return {
        state: record && record.actor === 'agent' ? 'agent-annotated' : 'curated',
        basis: 'legacy_capture',
        at: record && record.ts ? record.ts : null,
        actor_ids: actorIds(record && record.reviewer)
    };
}

function normalizeBaseline(value, record) {
    const fallback = legacyBaseline(record);
    if (typeof value === 'string' && isLifecycleState(value)) {
        fallback.state = value;
        return fallback;
    }
    if (!value || typeof value !== 'object') return fallback;
    return {
        state: isLifecycleState(value.state) ? value.state : fallback.state,
        basis: value.basis || fallback.basis,
        at: value.at || fallback.at,
        actor_ids: actorIds(value.actor_ids)
    };
}

function verificationView(record) {
    const source = record && typeof record === 'object' ? record : {};
    const lifecycle = source.lifecycle && typeof source.lifecycle === 'object' ? source.lifecycle : null;
    const baseline = normalizeBaseline(lifecycle && lifecycle.baseline, source);
    const stateValue = lifecycle && isLifecycleState(lifecycle.state) ? lifecycle.state : baseline.state;
    return {
        lifecycle: {
            baseline: baseline,
            state: stateValue,
            events: lifecycle && Array.isArray(lifecycle.events) ? lifecycle.events.slice() : []
        },
        provenance: normalizeProvenance(source),
        annotations: Array.isArray(source.annotations) ? source.annotations.slice() : [],
        active_annotation_id: source.active_annotation_id || null,
        checks: Array.isArray(source.checks) ? source.checks.slice() : [],
        legacy: !lifecycle || !source.provenance
    };
}

function ensureVerificationContract(record) {
    const view = verificationView(record);
    record.lifecycle = view.lifecycle;
    record.provenance = view.provenance;
    if (!Array.isArray(record.annotations) || !record.annotations.length) {
        const annotationId = record.provenance.annotation_id || verificationEventId();
        const screeningActors = record.provenance.actors.filter(function(actor) {
            return actor.roles.indexOf('screening') !== -1;
        }).map(function(actor) { return actor.id; });
        record.annotations = [{
            annotation_id: annotationId,
            annotation_type: 'screening_decision',
            at: record.ts || new Date().toISOString(),
            actor_ids: screeningActors.length ? screeningActors : actorIds(record.reviewer),
            body: annotationBody(record)
        }];
        record.active_annotation_id = annotationId;
    }
    if (!Array.isArray(record.checks)) record.checks = [];
    return record;
}

function actorIds(value) {
    const raw = Array.isArray(value) ? value : String(value || '').split(/[;,\s]+/);
    return raw.map(function(id) { return String(id || '').trim(); }).filter(function(id, index, all) {
        return !!id && all.indexOf(id) === index;
    });
}

function verificationEventId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return 'prism-' + window.crypto.randomUUID();
    return 'prism-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

const ANNOTATION_BODY_FIELDS = ['categories', 'decision', 'override', 'reason', 'override_reason', 'evidence', 'evidence_basis', 'analysis', 'text_source', 'ts', 'reviewer', 'actor'];

function annotationBody(record) {
    const body = {};
    ANNOTATION_BODY_FIELDS.forEach(function(field) {
        if (Object.prototype.hasOwnProperty.call(record || {}, field))
            body[field] = JSON.parse(JSON.stringify(record[field]));
    });
    return body;
}

function applyAnnotationBody(record, body) {
    ANNOTATION_BODY_FIELDS.forEach(function(field) {
        if (Object.prototype.hasOwnProperty.call(body, field))
            record[field] = JSON.parse(JSON.stringify(body[field]));
        else
            delete record[field];
    });
}

function annotationDiff(before, after, path) {
    path = path || '';
    if (JSON.stringify(before) === JSON.stringify(after)) return [];
    const beforeObject = before && typeof before === 'object' && !Array.isArray(before);
    const afterObject = after && typeof after === 'object' && !Array.isArray(after);
    if (beforeObject && afterObject) {
        const keys = Object.keys(Object.assign({}, before, after)).sort();
        return keys.reduce(function(changes, key) {
            const escaped = key.replace(/~/g, '~0').replace(/\//g, '~1');
            return changes.concat(annotationDiff(before[key], after[key], path + '/' + escaped));
        }, []);
    }
    return [{
        path: path || '/',
        before: before === undefined ? { status: 'absent' } : JSON.parse(JSON.stringify(before)),
        after: after === undefined ? { status: 'absent' } : JSON.parse(JSON.stringify(after))
    }];
}

function correctedAnnotationBody(record, value) {
    let body;
    try {
        body = typeof value === 'string' ? JSON.parse(value) : JSON.parse(JSON.stringify(value || {}));
    } catch (error) {
        return { ok: false, message: 'Die korrigierte Annotation ist kein gültiges JSON.' };
    }
    if (!body || typeof body !== 'object' || Array.isArray(body))
        return { ok: false, message: 'Die korrigierte Annotation muss ein JSON-Objekt sein.' };
    const current = annotationBody(record);
    ['ts', 'reviewer', 'actor'].forEach(function(field) {
        if (!Object.prototype.hasOwnProperty.call(body, field) && Object.prototype.hasOwnProperty.call(current, field))
            body[field] = current[field];
    });
    if (body.decision !== finalDecisionOf(body.categories || {}, !!body.override))
        return { ok: false, message: 'Decision, Kategorien und Override sind nicht konsistent.' };
    if (body.decision === 'Exclude' && !body.reason)
        return { ok: false, message: 'Eine korrigierte Exclude-Entscheidung braucht einen Ausschlussgrund.' };
    if (body.override && body.decision === 'Include' && !String(body.override_reason || '').trim())
        return { ok: false, message: 'Ein korrigierter Include-Override braucht eine Begründung.' };
    if (body.decision !== 'Include' && body.analysis !== undefined && body.analysis !== null)
        return { ok: false, message: 'Analysekodierung gehört nur zu einer Include-Entscheidung.' };
    const requirements = recordRequirements(body);
    if (!requirements.ok)
        return { ok: false, message: 'Die korrigierte Annotation ist unvollständig: ' + requirements.missing.join(', ') + '.' };
    const changes = annotationDiff(current, body);
    if (!changes.length)
        return { ok: false, message: 'Für corrected_and_accepted ist mindestens eine fachliche Änderung erforderlich.' };
    return { ok: true, body: body, changes: changes };
}

// One path records the expert's actors and activity on a record, whether the event
// is taken here or projected from the expert's file onto the agent track at load.
function applyVerificationProvenance(record, reviewer, actors, activity, isVerification) {
    ensureVerificationContract(record);
    const role = isVerification ? 'domain_expert' : 'publication_approval';
    const named = actorIds([].concat(actors || [], reviewer ? [reviewer] : []));
    const provenanceActors = record.provenance.actors = record.provenance.actors || [];
    named.forEach(function(id) {
        let actor = provenanceActors.find(function(item) { return item.id === id; });
        if (!actor) { actor = { id: id, type: 'person', roles: [] }; provenanceActors.push(actor); }
        actor.type = 'person';
        actor.roles = actorIds(actor.roles);
        if (actor.roles.indexOf(role) === -1) actor.roles.push(role);
    });
    if (!activity) return record;
    let activityRecord = record.provenance.activities.find(function(item) { return item.id === activity; });
    if (!activityRecord) {
        activityRecord = {
            id: activity,
            type: isVerification ? 'domain_expert_verification' : 'publication_approval',
            run_id: activity,
            method: isVerification
                ? 'prism_domain_expert_verification'
                : 'prism_publication_approval',
            prompt: {
                status: 'recorded',
                reference: 'knowledge/update-protocol.md#1.1-agent-assisted-completion-and-deferred-verification'
            },
            model: { status: 'not_applicable', value: 'not_applicable' },
            associated_actor_ids: []
        };
        record.provenance.activities.push(activityRecord);
    }
    activityRecord.associated_actor_ids = actorIds(activityRecord.associated_actor_ids);
    named.forEach(function(id) {
        if (activityRecord.associated_actor_ids.indexOf(id) === -1) activityRecord.associated_actor_ids.push(id);
    });
    return record;
}

function advanceVerification(record, target, details) {
    if (!canEdit()) return { ok: false, message: 'Zum Ändern zuerst Bearbeiten aktivieren.' };
    if (!record || typeof record !== 'object') return { ok: false, message: 'Kein Decision Record geladen.' };
    if (!isLifecycleState(target)) return { ok: false, message: 'Unzulässiger Zielstatus.' };
    const reviewer = String(details && details.reviewer_id || '').trim();
    const activity = String(details && details.activity_id || '').trim();
    const actors = actorIds(details && details.actor_ids);
    const note = String(details && details.note || '').trim();
    if (!reviewer) return { ok: false, message: 'Reviewer-ID ist erforderlich.' };
    if (!activity) return { ok: false, message: 'Activity-ID ist erforderlich.' };
    if (!actors.length) return { ok: false, message: 'Mindestens eine Actor-ID ist erforderlich.' };
    if (actors.indexOf(reviewer) === -1) actors.unshift(reviewer);

    const from = verificationView(record).lifecycle.state;
    if (LIFECYCLE_NEXT[from] !== target)
        return { ok: false, message: 'Statuswechsel ' + from + ' → ' + target + ' ist nicht zulässig.' };
    ensureVerificationContract(record);

    const isVerification = from === 'ai-agent-reviewed';
    const result = String(details && details.result || (isVerification ? 'accepted' : 'approved'));
    const allowed = isVerification
        ? ['accepted', 'corrected_and_accepted', 'changes_requested', 'rejected']
        : ['approved'];
    if (allowed.indexOf(result) === -1)
        return { ok: false, message: 'Unzulässiges Prüfergebnis.' };
    // An outcome that does not accept the record must say why; acceptance and
    // correction speak through the record and its field-level changes (ADR-042).
    if ((result === 'changes_requested' || result === 'rejected') && !note)
        return { ok: false, message: 'Eine kurze Notiz ist für dieses Prüfergebnis erforderlich.' };

    let correction = null;
    if (result === 'corrected_and_accepted') {
        correction = correctedAnnotationBody(record, details && details.corrected_annotation);
        if (!correction.ok) return correction;
    }
    const advances = ['accepted', 'corrected_and_accepted', 'approved'].indexOf(result) !== -1;
    const actualTarget = advances ? target : from;
    const at = new Date().toISOString();

    const event = {
        event_id: verificationEventId(), event_type: isVerification ? 'domain_expert_verification' : 'publication_approval',
        from: from, to: actualTarget, result: result,
        at: at, activity_id: activity, actor_ids: actors,
        annotation_id: record.active_annotation_id
    };
    if (note) event.note = note;
    applyVerificationProvenance(record, reviewer, actors, activity, isVerification);
    if (correction) {
        const correctionId = verificationEventId();
        record.annotations.push({
            annotation_id: correctionId,
            annotation_type: 'domain_expert_correction',
            supersedes: record.active_annotation_id,
            at: at,
            actor_ids: actors,
            // the governed contract requires a reason; without a note it names the
            // changed fields, which is what the correction states
            reason: note || ('In PRISM korrigiert: ' + correction.changes.map(function(change) { return change.path; }).join(', ')),
            changes: correction.changes,
            body: correction.body
        });
        record.active_annotation_id = correctionId;
        event.annotation_id = correctionId;
        applyAnnotationBody(record, correction.body);
    }
    record.lifecycle.events.push(event);
    record.lifecycle.state = actualTarget;
    return {
        ok: true, event: event, record: record, reviewer_id: reviewer,
        annotation: correction ? record.annotations[record.annotations.length - 1] : null
    };
}

function verificationValue(value, empty) {
    if (value === null || value === undefined || value === '') return '<span class="pt-verify-empty">' + EC.escapeHtml(empty || 'Nicht überliefert') + '</span>';
    if (Array.isArray(value)) return value.length ? EC.escapeHtml(value.join(', ')) : '<span class="pt-verify-empty">' + EC.escapeHtml(empty || 'Keine Angabe') + '</span>';
    if (typeof value === 'object') return EC.escapeHtml(JSON.stringify(value));
    return EC.escapeHtml(String(value));
}

// Provenance carries structured references. Rendering them as raw JSON made the
// panel unreadable exactly where the expert has to judge the evidence basis, so
// each kind is resolved to the line a reader can act on.
function verificationEmpty(text) { return '<span class="pt-verify-empty">' + EC.escapeHtml(text) + '</span>'; }

function hashPrefix(value) {
    const hash = String(value || '').trim();
    return hash ? hash.slice(0, 12) : '';
}

function provenanceRefLabel(item) {
    if (item === null || item === undefined || item === '') return '';
    if (typeof item !== 'object') return String(item);
    const label = String(item.path || item.reference || item.id || item.name || '').trim();
    const hash = hashPrefix(item.sha256 || item.hash);
    let text = item.type && label ? item.type + ': ' + label : (label || String(item.type || ''));
    if (!text) return '';
    if (hash) text += ', ' + hash;
    return text;
}

function promptLabel(prompt) {
    if (!prompt) return null;
    if (typeof prompt !== 'object') return String(prompt);
    if (prompt.status === 'legacy_gap' || prompt.status === 'unrecorded') return null;
    const reference = String(prompt.reference || prompt.id || prompt.path || '').trim();
    const version = String(prompt.version || '').trim();
    if (!reference && !version) return null;
    return version ? (reference ? reference + ', v' + version : 'v' + version) : reference;
}

function modelLabel(model) {
    if (!model) return null;
    if (typeof model !== 'object') return String(model);
    if (model.status === 'not_applicable') return 'nicht zutreffend';
    if (model.status === 'legacy_gap') return null;
    const id = String(model.id || model.value || model.reference || model.name || '').trim();
    return id && id !== 'unrecorded' ? id : null;
}

function verificationLabelValue(text, empty) {
    return text ? EC.escapeHtml(text) : verificationEmpty(empty || 'nicht überliefert');
}

function verificationRefList(items, empty) {
    const labels = (Array.isArray(items) ? items : []).map(provenanceRefLabel).filter(function(label) { return !!label; });
    if (!labels.length) return verificationEmpty(empty);
    return '<ul class="pt-verify-refs">' + labels.map(function(label) {
        return '<li>' + EC.escapeHtml(label) + '</li>';
    }).join('') + '</ul>';
}

function lifecycleLabel(value) { return LIFECYCLE_LABELS[value] || String(value || ''); }

function dateLabel(value) {
    const time = Date.parse(value || '');
    if (!Number.isFinite(time)) return '';
    const d = new Date(time);
    return String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.' + d.getFullYear();
}

// Provenance of a governed record, collapsed below the assessment: activities with
// prompt and model, sources, derivations, annotations and deterministic checks.
function provenanceHtml(record) {
    const view = verificationView(record);
    const provenance = view.provenance || {};
    const activities = provenance.activities || [];
    let h = '<details class="pt-provenance-details"><summary>Provenienz</summary><div class="pt-provenance-body">';
    h += '<dl class="pt-verification-grid">' +
        '<div><dt>Annotation</dt><dd>' + verificationValue(provenance.annotation_id) + '</dd></div>' +
        '<div><dt>Ausgangsstand</dt><dd>' + EC.escapeHtml(lifecycleLabel(view.lifecycle.baseline.state)) +
            (view.lifecycle.baseline.basis ? ', ' + EC.escapeHtml(view.lifecycle.baseline.basis) : '') + '</dd></div></dl>';
    activities.forEach(function(activity) {
        h += '<div class="pt-verification-activity"><p>' + EC.escapeHtml(activity.type) + ', ' + verificationValue(activity.run_id) + '</p>' +
            '<dl class="pt-verification-grid"><div><dt>Prompt</dt><dd>' + verificationLabelValue(promptLabel(activity.prompt)) + '</dd></div>' +
            '<div><dt>Modell</dt><dd>' + verificationLabelValue(modelLabel(activity.model)) + '</dd></div></dl></div>';
    });
    if (provenance.legacy_gap) h += '<p class="pt-legacy-gap">' + EC.escapeHtml(String(provenance.legacy_gap)) + '</p>';
    h += '<p class="pt-provenance-label">Quellen</p>' + verificationRefList(provenance.used_sources, 'Keine Quellenprovenienz');
    h += '<p class="pt-provenance-label">Abgeleitet aus</p>' + verificationRefList(provenance.derived_from, 'Keine abgeleiteten Artefakte');
    h += '<p class="pt-provenance-label">Annotationen</p><ol class="pt-verify-refs">' + view.annotations.map(function(annotation) {
        const recode = annotation.annotation_type === 'ai_agent_recode'
            ? ', KI-Neukodierung' + (annotation.codebook_version ? ' nach Codebuch ' + EC.escapeHtml(annotation.codebook_version) : '') : '';
        return '<li>' + verificationValue(annotation.annotation_id) + recode + (annotation.supersedes ? ', ersetzt ' + EC.escapeHtml(annotation.supersedes) : '') +
            (annotation.annotation_id === view.active_annotation_id ? ', aktiv' : '') + '</li>';
    }).join('') + '</ol>';
    h += '<p class="pt-provenance-label">Validierungen</p>' + (view.checks.length ? '<ol class="pt-verify-refs">' + view.checks.map(function(check) {
        return '<li>' + verificationValue(check.check_type) + ': ' + verificationValue(check.status) + ', ' + EC.escapeHtml(dateLabel(check.at)) + '</li>';
    }).join('') + '</ol>' : verificationEmpty('Keine Validierungsquittung'));
    return h + '</div></details>';
}

// The event history in one line, oldest first.
function historyHtml(record) {
    const events = verificationView(record).lifecycle.events;
    if (!events.length) return '';
    return '<p class="pt-history">Verlauf: ' + events.map(function(event) {
        const result = event.event_type === 'ai_agent_recode' ? 'KI-Neukodierung'
            : event.result && RESULT_LABELS[event.result] && event.to === event.from
            ? RESULT_LABELS[event.result] : lifecycleLabel(event.to);
        return EC.escapeHtml(result) + (event.at ? ' ' + EC.escapeHtml(dateLabel(event.at)) : '');
    }).join(' → ') + '</p>';
}

// ---- drafts: the editable copy of the current annotation ----

function cleanLevels(categories) {
    const out = {};
    ALL_CATS.forEach(function(c) { const level = catLevel((categories || {})[c]); if (level) out[c] = level; });
    return out;
}

function derivedFromExpert(record) {
    const items = record && record.provenance && Array.isArray(record.provenance.derived_from) ? record.provenance.derived_from : [];
    return items.some(function(item) { return item && item.type === 'consolidated_expert_assessment'; });
}

function seedDraft(p, subject) {
    const w = emptyWork(p.id);
    w.seed = subject.kind;
    const r = subject.record;
    if (!r) return w;
    w.cats = cleanLevels(r.categories);
    w.override = !!r.override;
    w.reason = r.reason || null;
    w.overrideReason = r.override_reason || null;
    w.evidence = JSON.parse(JSON.stringify(r.evidence || {}));
    w.analysis = r.analysis ? JSON.parse(JSON.stringify(r.analysis)) : undefined;
    if (subject.kind === 'expert') {
        w.expertBasis = JSON.parse(JSON.stringify(w.cats));
        w.derivedFromExpert = true;
    } else if (subject.kind === 'own') {
        const basis = r.evidence_basis || {};
        const expertBasis = {};
        Object.keys(basis).forEach(function(c) {
            if (basis[c] === 'expert_assessment' && catLevel((r.categories || {})[c])) expertBasis[c] = catLevel(r.categories[c]);
        });
        if (Object.keys(expertBasis).length) w.expertBasis = expertBasis;
        w.derivedFromExpert = derivedFromExpert(r);
    }
    return w;
}

// A stored draft wins only once the reviewer changed it; otherwise the draft is seeded
// afresh, so it follows the current annotation when a folder or track loads later.
function draftFor(p) {
    const stored = drafts[draftKey(p.id)];
    if (stored && stored.dirty) return stored;
    const fresh = seedDraft(p, paperSubject(p));
    drafts[draftKey(p.id)] = fresh;
    return fresh;
}

function markDirty() {
    if (!work || !work.pid) return;
    const first = !work.dirty;
    work.dirty = true;
    drafts[draftKey(work.pid)] = work;
    // the message is about the state before this change
    if (project && saveStatus.kind === 'saved') setSaveStatus('local', '');
    saveLocal();
    if (project && first) refreshCorpusList();
}

function discardDraft(p) {
    delete drafts[draftKey(p.id)];
    work = draftFor(p);
    saveLocal();
    refreshAssess();
    if (project) refreshCorpusList();
}

// Categories taken over unchanged from the expert decision and without a Paper pin.
function draftEvidenceBasis(w) {
    const basis = {};
    if (!w) return basis;
    const formal = isFormalExclusion({ decision: finalDecisionOf(w.cats, w.override), reason: w.reason });
    ALL_CATS.forEach(function(c) {
        const level = catLevel(w.cats[c]);
        if (!level || (w.evidence[c] || []).some(isPaperEvidence)) return;
        if (w.expertBasis && w.expertBasis[c] === level) basis[c] = 'expert_assessment';
        else if (formal) basis[c] = 'formal_exclusion';
    });
    return basis;
}

// A formal exclusion (duplicate, publication type, missing full text, language) judges
// the record, not its content, so the categories set with it need no Paper Beleg.
// They are kept as the reviewer's statement and marked formal_exclusion (ADR-048).
function isFormalExclusion(record) {
    return !!(record && record.decision === 'Exclude' && FORMAL_REASONS.indexOf(record.reason) !== -1);
}

function workingTextSource() {
    return currentTextSource;
}

function workingDecisionRecord() {
    const decision = finalDecisionOf(work.cats, work.override);
    const textSource = workingTextSource();
    if (decision === 'Include' && runActor === 'agent') work.analysis = sanitizeAnalysis(work.analysis || {}, textSource);
    const record = {
        categories: work.cats,
        decision: decision,
        override: !!work.override,
        reason: decision === 'Exclude' ? (work.reason || null) : null,
        override_reason: work.override && decision === 'Include' ? (String(work.overrideReason || '').trim() || null) : null,
        evidence: work.evidence,
        analysis: decision === 'Include' ? work.analysis : undefined,
        text_source: textSource,
        actor: runActor
    };
    const basis = draftEvidenceBasis(work);
    if (Object.keys(basis).length) record.evidence_basis = basis;
    return record;
}

function paperEvidenceOnly(evidence) {
    const out = {};
    ALL_CATS.forEach(function(c) {
        const items = ((evidence || {})[c] || []).filter(isPaperEvidence);
        if (items.length) out[c] = items;
    });
    return out;
}

// The substantive content of a record, for deciding whether a draft changed it.
function substanceOf(record) {
    const decision = record.decision;
    return JSON.stringify({
        categories: cleanLevels(record.categories),
        decision: decision,
        override: !!record.override,
        reason: decision === 'Exclude' ? (record.reason || null) : null,
        override_reason: decision === 'Include' && record.override ? (String(record.override_reason || '').trim() || null) : null,
        evidence: paperEvidenceOnly(record.evidence),
        analysis: decision === 'Include' ? sanitizeAnalysis(record.analysis || {}, record.text_source) : null
    });
}

// What the single save action does for the open paper.
function saveMode(p, subject) {
    if (!canEdit() || !p) return 'none';
    if (subject.kind === 'own' && substanceOf(workingDecisionRecord()) === substanceOf(subject.record)) return 'none';
    return 'record';
}

function draftReasons(p, subject, mode) {
    if (mode === 'none') return [];
    if (paperIdentityRequired(p) && !paperIdentityReady(p)) return ['Werk- oder Fassungsbindung fehlt'];
    const reasons = [];
    const record = workingDecisionRecord();
    const missing = pinsRequiredForRecord(record, !!(work && work.derivedFromExpert)) ? paperEvidenceMissing(record.categories, record.evidence, record.evidence_basis) : [];
    if (missing.length) reasons.push('Beleg fehlt für ' + missing.map(function(c) { return CAT_LABELS[c]; }).join(', ') +
        '. Textstelle markieren oder Suchtreffer anheften');
    // an untouched draft derives Exclude only because nothing is chosen yet
    if (record.decision === 'Exclude' && !record.reason) reasons.push(subject.kind === 'empty' && !work.dirty ? 'Noch nicht bewertet' : 'Ausschlussgrund wählen');
    if (record.decision === 'Include' && record.override && !record.override_reason) reasons.push('Abweichung begründen');
    if (analysisRequired(record) && !analysisRequirements(record).ok) reasons.push('Analysekodierung unvollständig');
    return reasons;
}

function storageReason() {
    if (!state.reviewer) return 'Kürzel festlegen';
    if (reviewerFileErrors[state.reviewer]) return 'Datei gesperrt';
    if (!trialMode && connecting) return 'Ordner wird abgeglichen';
    if (!trialMode && !screeningHandle) return 'Arbeitsordner verbinden';
    if (readingPending) return 'Text lädt';
    return '';
}

function saveGate(p) {
    const subject = paperSubject(p);
    const mode = saveMode(p, subject);
    const reasons = draftReasons(p, subject, mode);
    if (localConflicts[draftKey(p.id)])
        return { ok: false, mode: mode, storage: 'Nicht gespeichert. Zuerst eine der beiden Fassungen wählen', reasons: [], label: 'Nicht gespeichert' };
    // the open draft may be incomplete, the work of the other papers is stored all the same
    if (mode === 'none' && recordUnsaved(p) || (mode === 'none' || reasons.length) && trialMode && localProblem && Object.keys(unsaved).length)
        return { ok: true, mode: 'file', storage: '', reasons: reasons, label: 'Nicht gespeichert, erneut versuchen' };
    // records held only in the browser (a restored recovery, a failed write) are written
    // by the same save action while the open paper is unchanged, also when that paper
    // has no record yet and its untouched draft would itself be incomplete
    if ((mode === 'none' || !work.dirty) && canEdit() && !trialMode && state.reviewer && reviewerRecoveryPending[state.reviewer]) {
        const pending = storageReason();
        return { ok: !pending, mode: 'file', storage: pending, reasons: [], label: 'Ausstehende Änderungen in die Datei schreiben' };
    }
    const storage = mode === 'none' ? '' : storageReason();
    const label = mode === 'none' ? 'Gespeichert, keine Änderung' : 'Bewertung speichern';
    return { ok: mode !== 'none' && !storage && !reasons.length, mode: mode, storage: storage, reasons: reasons, label: label };
}

// ---- right: assessment rail ----

// Shared category chip (docs/css/research.css, "Category chip (shared)"). level 0 is
// off, 1 teilweise (aria-pressed mixed), 2 ja. The colour comes from the schema.
function categoryChipHtml(cat, level, opts) {
    opts = opts || {};
    const lvl = catLevel(level);
    const pressed = lvl === 2 ? 'true' : (lvl === 1 ? 'mixed' : 'false');
    const description = [CAT_DEFS[cat] || ''];
    if (opts.expertBasis) description.push('Expert:innen-Urteil, ohne Textbeleg.');
    return '<button type="button" class="category-chip' + (opts.compact ? ' category-chip--compact' : '') +
        (opts.expertBasis ? ' pt-chip-expert' : '') + (opts.unbelegt ? ' pt-chip-unbelegt' : '') + '" data-cat="' + EC.escapeHtml(cat) + '" data-level="' +
        (lvl === 1 ? 'teilweise' : (lvl === 2 ? 'ja' : 'nein')) + '" aria-pressed="' + pressed + '" style="--chip-color:' +
        EC.escapeHtml(CAT_COLOR[cat] || '') + '"' + (opts.inlineDefinition ? ' aria-describedby="pt-cat-def"' : ' title="' + EC.escapeHtml(description.join(' ').trim()) + '"') +
        (opts.disabled ? ' disabled' : '') + '>' +
        '<span class="chip-dot" aria-hidden="true"></span><span class="chip-label">' + EC.escapeHtml(CAT_LABELS[cat] || cat) + '</span>' +
        (lvl === 1 ? '<span class="pt-sr-only">, teilweise</span>' : '') +
        (opts.unbelegt ? '<span class="pt-sr-only">, Beleg fehlt</span>' : '') +
        '</button>';
}

// Test seam kept under its former name: the panel toggle for one category.
function chipHtml(cat, level, locked) { return categoryChipHtml(cat, level, { disabled: !!locked }); }

function railEditable(p, subject) {
    if (!canEdit() || !p) return false;
    return !(paperIdentityRequired(p) && !paperIdentityReady(p));
}

// A changed draft that waits in Bearbeiten is named in Lesen, so leaving the mode never
// hides unsaved work.
function canEditAvailableDraft(draft) { return !!(draft && draft.dirty && !acceptanceMode && modeSwitchAvailable()); }

function provenanceLine(p, subject) {
    if (subject.kind === 'own') {
        const r = subject.record;
        let text = acceptanceMode ? 'Vorgeschlagenes Testurteil' : 'Deine Bewertung' + (r.ts ? ', gespeichert ' + dateLabel(r.ts) : '');
        if (derivedFromExpert(r)) text += ', aus der Expert:innen-Entscheidung';
        return text;
    }
    if (subject.kind === 'expert') {
        return 'Vorbelegt: Expert:innen-Entscheidung';
    }
    // The empty controls say so themselves; without them one word names the state. Another
    // reviewer's record stands under Andere Bewertungen.
    return railEditable(p, subject) || peerKeysFor(p).length ? '' : 'Offen';
}

// Stored values stay Include, Exclude and Unclear; a host can keep them as labels.
const DECISION_LABELS = Object.assign({ Include: 'Einschluss', Exclude: 'Ausschluss', Unclear: 'Unklar' }, HOST.decisionLabels);
function decisionLabel(decision) { return DECISION_LABELS[decision] || decision; }

function decisionBadgeHtml(record) {
    return '<span class="pt-decision pt-decision-' + decCls(record.decision) + '" id="pt-decision">' + EC.escapeHtml(decisionLabel(record.decision)) + '</span>';
}

// An expert Exclude taken over against the derivation rule (ADR-042 decision 3) showed
// the same fact four times: the decision, the derived value, the switched-on override
// and the confirmation reason. It is stated once as a sentence below the head; the
// override and the reason stay editable behind one disclosure in Bearbeiten. The record
// itself is unchanged.
function expertAdoptedExclusion(record) {
    return !!(record && record.decision === 'Exclude' && record.override && record.reason === EXPERT_EXCLUSION_REASON);
}

function verdictLineHtml(record) {
    return '<p class="pt-verdict" id="pt-verdict">Ausgeschlossen durch Expert:innen, Kategorien ergäben ' +
        EC.escapeHtml(decisionLabel(deriveDecision(record.categories || {}))) + '</p>';
}

let verdictEditOpenFor = null; // paper id whose disclosure the reviewer opened, kept across re-renders

// Every assigned category is taken over from the expert decision and none has a passage.
function expertWithoutPins(record) {
    const set = ALL_CATS.filter(function(c) { return catLevel((record.categories || {})[c]) > 0; });
    return set.length > 0 && set.every(function(c) {
        return (record.evidence_basis || {})[c] === 'expert_assessment' && !((record.evidence || {})[c] || []).length;
    });
}

// One row per pin; categories without a pin are summarised in one line each for the
// expert judgement taken over without a passage and for a missing Paper Beleg.
function evidenceRowsHtml(record, editable) {
    const evidence = record.evidence || {};
    const basis = record.evidence_basis || {};
    const rows = [];
    const expertOnly = [], formalOnly = [], missing = [];
    const dotOf = function(c) {
        return '<span class="chip-dot" aria-hidden="true" style="--chip-color:' + EC.escapeHtml(CAT_COLOR[c] || '') + '"></span>';
    };
    const noPinNeeded = excludeNeedsNoPin(record, false);
    ALL_CATS.forEach(function(c) {
        const pins = evidence[c] || [];
        const level = catLevel((record.categories || {})[c]);
        if (!pins.length && !level) return;
        const dot = dotOf(c);
        const label = '<span class="pt-evid-cat">' + EC.escapeHtml(CAT_LABELS[c]) + '</span>';
        if (!pins.length) {
            (basis[c] === 'expert_assessment' ? expertOnly : ((basis[c] === 'formal_exclusion' || noPinNeeded) ? formalOnly : missing)).push(c);
            return;
        }
        pins.forEach(function(ev, i) {
            const llm = evidenceLayer(ev) === 'llm_distillate';
            // only deviations are marked: an LLM layer pin and a pin set by an agent
            const mark = llm ? '<span class="pt-evid-origin">LLM</span>' : (ev && ev.actor === 'agent' ? '<span class="pt-evid-origin">Agent</span>' : '');
            rows.push('<li class="pt-evid-row">' + dot + label + mark +
                '<button type="button" class="pt-evid-snip" data-evidence="own:' + EC.escapeHtml(c) + ':' + i + '" title="' + EC.escapeHtml(ev.snippet || ev.term || '') + '">' + EC.escapeHtml(ev.snippet || ev.term || '') + '</button>' +
                (editable ? '<button type="button" class="pt-evid-x" data-cat="' + EC.escapeHtml(c) + '" data-i="' + i +
                    '" aria-label="Beleg zu ' + EC.escapeHtml(CAT_LABELS[c]) + ' entfernen">&times;</button>' : '') + '</li>');
        });
    });
    // a label line with the categories as small chips beneath it
    const summary = function(cats, cls, text) {
        if (!cats.length) return;
        rows.push('<li class="pt-evid-summary ' + cls + '"><span class="pt-evid-label">' + text + '</span>' +
            '<span class="pt-evid-chips">' + cats.map(function(c) {
                return '<span class="category-chip category-chip--compact" style="--chip-color:' + EC.escapeHtml(CAT_COLOR[c] || '') + '">' +
                    '<span class="chip-dot" aria-hidden="true"></span><span class="chip-label">' + EC.escapeHtml(CAT_LABELS[c]) + '</span></span>';
            }).join('') + '</span></li>');
    };
    // Where this holds for every category, the sign beside the provenance line says it.
    if (!expertWithoutPins(record)) summary(expertOnly, 'is-basis', 'Expert:innen-Urteil, ohne Textbeleg');
    // an exclusion needs no passage, which the standalone page does not have to state
    if (!project) summary(formalOnly, 'is-basis', 'Formaler Ausschluss, ohne Textbeleg');
    if (!editable) {
        if (record.actor === 'agent') summary(missing, 'is-missing', 'Paper-Beleg fehlt');
        else summary(missing, 'is-basis', 'Ohne Textbeleg');
    }
    if (!rows.length) return '';
    return '<section class="pt-evid" aria-labelledby="pt-evid-title"><h2 class="pt-sub-head" id="pt-evid-title">Belege</h2><ul class="pt-evid-list">' + rows.join('') + '</ul></section>';
}

// Test seam kept under its former name.
function evidenceListHtml(evidence, locked) {
    return evidenceRowsHtml({ categories: {}, evidence: evidence }, !locked);
}

// The one reference for human reviewers (ADR-042, ADR-044): the consolidated expert
// decision where it is not the subject, which is a human judgement. Neither the LLM
// assessment nor the agent record is shown before or beside the human decision.
function referenceProposalsHtml(p, subject) {
    if (!referencesAllowed()) return '';
    subject = subject || paperSubject(p);
    const expert = subject.kind !== 'expert' ? expertAssessment(p) : null;
    if (!expert) return '';
    const dots = function(cats) {
        const set = ALL_CATS.filter(function(c) { return catLevel(cats[c]) > 0; });
        return set.length ? '<span class="pt-ref-cats" aria-hidden="true">' + set.map(function(c) {
            return '<span class="chip-dot" style="--chip-color:' + EC.escapeHtml(CAT_COLOR[c] || '') + '"></span>';
        }).join('') + '</span><span class="pt-sr-only">: ' + EC.escapeHtml(set.map(function(c) { return CAT_LABELS[c]; }).join(', ')) + '</span>' : '';
    };
    let h = '<section class="pt-references" id="pt-references" aria-label="Referenzen">';
    h += '<p class="pt-ref pt-ref-expert"><span class="pt-ref-label">Expert:innen-Entscheidung</span> <strong class="pt-dec-' +
        decCls(expert.decision) + '">' + EC.escapeHtml(decisionLabel(expert.decision)) + '</strong>' + dots(expert.categories) + '</p>';
    return h + '</section>';
}

// One row per category: the own judgement as a toggle, beside it one column per other
// reviewer. Lesen lists only the categories somebody assigned.
function judgementTableHtml(p, record, editable, unbelegt) {
    const peers = shownPeerKeys(p).map(function(key) { return Object.assign({ key: key }, peerTracks[key], { record: peerTracks[key].records[p.id] }); });
    const cats = record ? record.categories || {} : {}, basis = record ? record.evidence_basis || {} : {};
    // an untouched own column is no judgement yet, so it differs from nobody
    const decided = record && !(editable && !work.dirty && paperSubject(p).kind === 'empty');
    const levels = function(c) { return (decided ? [catLevel(cats[c])] : []).concat(peers.map(function(peer) { return judgedLevel(peer.record, c, peer); })); };
    const span = 1 + peers.length;
    const head = function(text, id) { return '<tr><th class="pt-sub-head" scope="rowgroup" colspan="' + span + '"' + (id ? ' id="' + id + '"' : '') + '>' + EC.escapeHtml(text) + '</th></tr>'; };
    let h = '<div class="pt-judgements-scroll"><table class="pt-judgements' + (record || editable ? '' : ' is-others') + '" id="pt-judgements" tabindex="-1" aria-label="Bewertung">';
    if (peers.length) h += '<thead><tr><th scope="col">' + (record || editable ? 'Ich' : '<span class="pt-sr-only">Kategorie</span>') + '</th>' + peers.map(function(peer) {
        const date = dateLabel(peer.record.ts);
        return '<th scope="col"' + (date ? ' title="Gespeichert ' + EC.escapeHtml(date) + '"' : '') + '>' + EC.escapeHtml(peer.label) + '</th>';
    }).join('') + '</tr></thead>';
    CAT_GROUPS.forEach(function(group, i) {
        const label = groupLabels[i] || group.key;
        const shown = editable ? group.cats : group.cats.filter(function(c) { return levels(c).some(Boolean); });
        h += '<tbody class="pt-dim">' + head(label, 'pt-dim-' + group.key) + (shown.length ? shown.map(function(c) {
            const all = levels(c);
            return '<tr' + (peers.length && levelsDiffer(all) ? ' class="is-different"' : '') + '><th scope="row">' +
                categoryChipHtml(c, cats[c], { disabled: !editable, expertBasis: basis[c] === 'expert_assessment', unbelegt: unbelegt.indexOf(c) !== -1, inlineDefinition: editable }) +
                '</th>' + peers.map(function(peer) { return '<td>' + peerLevelHtml(peer, c) + '</td>'; }).join('') + '</tr>';
        }).join('') : '<tr><td class="pt-dim-none" colspan="' + span + '">keine</td></tr>') + (editable && project ? '<tr><td colspan="' + span + '">' + newCategoryHtml(group, label) + '</td></tr>' : '') + '</tbody>';
    });
    h += '<tbody class="pt-outcome-rows"><tr' + (decided && peers.some(function(peer) { return peer.record.decision !== record.decision; }) ||
            peers.some(function(peer) { return peer.record.decision !== peers[0].record.decision; }) ? ' class="is-different"' : '') +
        '><th scope="row"><span class="pt-own-outcome"><span>Entscheidung</span>' + (decided ? decisionBadgeHtml(record) : '') + '</span></th>' +
        peers.map(function(peer) { return '<td>' + EC.escapeHtml(decisionLabel(peer.record.decision)) + '</td>'; }).join('') + '</tr>';
    if (peers.some(function(peer) { return peer.record.decision === 'Exclude' && peer.record.reason; }))
        h += '<tr' + (new Set((decided ? [record] : []).concat(peers.map(function(peer) { return peer.record; })).filter(function(r) {
            return r.decision === 'Exclude' && r.reason; }).map(function(r) { return r.reason; })).size > 1 ? ' class="is-different"' : '') +
            '><th scope="row">Ausschlussgrund</th>' + peers.map(function(peer) {
            return '<td>' + (peer.record.decision === 'Exclude' && peer.record.reason ? EC.escapeHtml(reasonLabel(peer.record.reason)) : '') + '</td>';
        }).join('') + '</tr>';
    return h + '</tbody></table></div>' + peers.map(peerNotesHtml).join('');
}

// The judgement of another reviewer on one category leads to its passage, or says that there is none.
function peerLevelHtml(peer, c) {
    const level = judgedLevel(peer.record, c, peer);
    if (level === null) return '<span title="Diese Kategorie gab es in dieser Bewertung nicht.">–<span class="pt-sr-only"> Kategorie nicht vorhanden</span></span>';
    const pins = [];
    ((peer.record.evidence || {})[c] || []).forEach(function(ev, index) {
        if (isPaperEvidence(ev)) pins.push({ ref: 'peer-' + peer.key + ':' + c + ':' + index, text: ev.snippet || ev.term || '' });
    });
    const state = level ? '<span class="pt-peer-level" data-level="' + level + '" style="--chip-color:' + EC.escapeHtml(CAT_COLOR[c] || '') + '">' + CAT_STATE[level] + '</span>' : CAT_STATE[level];
    if (!pins.length) return state + (level ? '<small>ohne Stelle</small>' : '');
    return '<button type="button" class="pt-peer-pin" data-evidence="' + EC.escapeHtml(pins[0].ref) + '" title="' +
        EC.escapeHtml(pins.map(function(pin) { return '„' + pin.text + '“'; }).join('\n')) + '">' + state +
        '<span class="pt-sr-only">, zur Textstelle</span></button>';
}

// What another assessment holds beyond the rows: a justification and categories unknown here.
function peerNotesHtml(peer) {
    const r = peer.record;
    let h = '';
    if (r.override && r.override_reason) h += '<p class="pt-peer-note">Begründung von ' + EC.escapeHtml(peer.label) + ': ' + EC.escapeHtml(r.override_reason) + '</p>';
    const foreign = Object.keys(r.categories || {}).filter(function(c) { return !CAT_LABELS[c] && catLevel(r.categories[c]); });
    if (project && foreign.length) h += '<p class="pt-peer-note">Eigene Kategorien von ' + EC.escapeHtml(peer.label) + ': ' +
        EC.escapeHtml(foreign.map(function(c) { return peerCodeLabel(peer.key, c); }).join(', ')) + '</p>';
    return h;
}

function newCategoryHtml(group, label) {
    return '<details class="pt-new-code"><summary>+ Kategorie</summary><form class="pt-code-form" data-group="' + EC.escapeHtml(group.key) + '">' +
        '<input name="label" aria-label="Neue Kategorie in ' + EC.escapeHtml(label) + '" required maxlength="55" placeholder="Neue Kategorie">' +
        '<button class="pt-btn pt-btn-sm" type="submit">Hinzufügen</button></form></details>';
}

function othersPendingHtml(p) {
    const count = !canEdit() || isCaptured(p) ? 0 : peerKeysFor(p).length + (machineComparison(p) ? 1 : 0);
    if (!count) return '';
    const button = function(text) { return '<button type="button" class="pt-link-btn" id="pt-show-peers">' + text + '</button>'; };
    return '<p class="pt-others-pending">' + (othersRequested ? button('Andere Bewertungen bis zum Speichern ausblenden')
        : (count === 1 ? 'Eine andere Bewertung erscheint' : count + ' andere Bewertungen erscheinen') + ' nach dem Speichern. ' + button('Jetzt zeigen')) + '</p>';
}

// The codebook text of one category, verbatim from category_schema.json: the definition
// and what does not count (examples_negative). It fills the panel below the toggles while
// a toggle has focus or the pointer.
function categoryDefinitionHtml(cat) {
    const negative = CAT_NEGATIVE[cat] || [];
    return '<p class="pt-cat-def-name">' + EC.escapeHtml(CAT_LABELS[cat] || cat) + '</p>' +
        '<p class="pt-cat-def-text">' + EC.escapeHtml(CAT_DEFS[cat] || '') + '</p>' +
        (negative.length ? '<p class="pt-cat-def-neg"><span class="pt-cat-def-label">Zählt nicht:</span> ' +
            negative.map(function(example) { return EC.escapeHtml(example); }).join('; ') + '</p>' : '');
}

let pointerDown = false;
document.addEventListener('pointerdown', function() { pointerDown = true; }, true);
['pointerup', 'pointercancel'].forEach(function(type) { document.addEventListener(type, function() { pointerDown = false; }, true); });

function bindCategoryDefinitions(col) {
    const panel = col.querySelector('#pt-cat-def');
    if (!panel) return;
    let hovered = null;
    const show = function() {
        const focused = document.activeElement && col.contains(document.activeElement) &&
            document.activeElement !== quietChip && document.activeElement.matches('.pt-dim .category-chip') ? document.activeElement : null;
        const chip = hovered || focused;
        if (!chip) { panel.hidden = true; panel.removeAttribute('data-cat'); return; }
        if (panel.getAttribute('data-cat') !== chip.dataset.cat) {
            panel.innerHTML = categoryDefinitionHtml(chip.dataset.cat);
            panel.setAttribute('data-cat', chip.dataset.cat);
        }
        panel.hidden = false;
    };
    col.querySelectorAll('.pt-dim .category-chip').forEach(function(chip) {
        chip.addEventListener('mouseenter', function() { hovered = chip; show(); });
        chip.addEventListener('mouseleave', function() { if (hovered === chip) hovered = null; show(); });
        chip.addEventListener('focus', show);
        // the blur fires before the next element takes focus
        // while the mouse is down the panel stays, since its end would move the control being clicked
        chip.addEventListener('blur', function() {
            quietChip = null;
            if (pointerDown) document.addEventListener('pointerup', function() { window.setTimeout(show, 0); }, { once: true });
            else window.setTimeout(show, 0);
        });
    });
    show();
}

const TEXT_SOURCE_LABELS = { raw: 'Volltext', abstract: 'nur Abstract', none: 'kein Papertext' };

// The text basis of what the panel shows: the stored text_source of an own record, the
// text currently read for a draft. An expert prefill names none, since the earlier Excel
// workflow did not record it.
function textBasisHtml(subject, editable, record) {
    let label = null;
    if (editable) label = readingPending ? 'Text lädt' : TEXT_SOURCE_LABELS[currentTextSource];
    else if (subject.kind === 'own' && record) label = TEXT_SOURCE_LABELS[record.text_source];
    // the full text is the normal case; only a weaker basis is marked
    return label && label !== TEXT_SOURCE_LABELS.raw ? '<p class="pt-text-basis" id="pt-text-basis">Textbasis: ' + label + '</p>' : '';
}

function reasonChipsHtml(record, editable) {
    const offerExpert = work && (work.derivedFromExpert || work.seed === 'expert');
    const reasons = EXCLUSION_REASONS.filter(function(r) {
        return r !== EXPERT_EXCLUSION_REASON || offerExpert || record.reason === r;
    });
    return '<div class="pt-reason-block" id="pt-reason-block"><p class="pt-sub-head" id="pt-reason-title">Ausschlussgrund</p>' +
        '<div class="pt-reason-chips" role="group" aria-labelledby="pt-reason-title">' + reasons.filter(function(r) {
            return editable || record.reason === r;
        }).map(function(r) {
            const on = record.reason === r;
            return '<button type="button" class="pt-reason-chip' + (on ? ' sel' : '') + '" data-reason="' + EC.escapeHtml(r) + '" aria-pressed="' + on + '"' +
                (editable ? '' : ' disabled') + '>' + EC.escapeHtml(reasonLabel(r)) + '</button>';
        }).join('') + '</div></div>';
}

// The rule in the words of this article, since the decision is derived and not clicked.
function decisionWhyHtml(record, untouched) {
    const each = CAT_GROUPS.length > 1 ? 'in jeder Gruppe ' : '';
    let text;
    if (untouched) text = 'Einschluss, wenn ' + each + 'mindestens eine Kategorie zutrifft.';
    else if (record.override) text = 'Aus den Kategorien ergäbe sich ' + decisionLabel(deriveDecision(record.categories || {})) + '.';
    else {
        const least = Math.min.apply(null, CAT_GROUPS.map(function(group) { return dimLevel(group.cats, record.categories || {}); }));
        const names = CAT_GROUPS.map(function(group, i) { return dimLevel(group.cats, record.categories || {}) === least ? groupLabels[i] || group.key : ''; }).filter(Boolean);
        text = (least === 2 ? each + 'trifft eine Kategorie zu' : 'in ' + names.join(' und ') + (least ? ' trifft nur teilweise etwas zu' : ' trifft nichts zu')) + '.';
        text = text.charAt(0).toUpperCase() + text.slice(1);
    }
    return '<p class="pt-why' + (record.override ? ' pt-derived' : '') + '">' + EC.escapeHtml(text) + '</p>';
}

function overrideHtml(record, editable) {
    if (!editable && !record.override) return '';
    const derived = deriveDecision(record.categories || {});
    let h = '<div class="pt-override-row"><label class="pt-override"><span class="pt-switch"><input type="checkbox" id="pt-override"' +
        (record.override ? ' checked' : '') + (editable ? '' : ' disabled') + '><span class="pt-switch-track"></span></span> ' +
        (derived === 'Include' ? 'Trotzdem ausschließen' : 'Trotzdem einschließen') + '</label></div>';
    if (record.override && record.decision === 'Include') {
        h += '<label class="pt-override-block" for="pt-override-reason"><span class="pt-sub-head">Begründung</span>' +
            '<textarea id="pt-override-reason" class="pt-override-input" rows="2" placeholder="Warum abweichend?"' + (editable ? '' : ' readonly') + '>' +
            EC.escapeHtml((editable ? work.overrideReason : record.override_reason) || '') + '</textarea></label>';
    }
    return h;
}

function analysisEntryHtml(record, editable) {
    if (!analysisStepOffered() || record.decision !== 'Include' || !anFields.length) return '';
    const req = analysisRequirements(record);
    return '<div class="pt-analysis-entry"><span class="pt-sub-head">Analysekodierung</span>' +
        '<span class="pt-analysis-state ' + (req.ok ? 'is-complete' : 'is-open') + '">' + (req.ok ? 'vollständig' : 'unvollständig') + '</span>' +
        '<button type="button" class="pt-btn pt-btn-sm" id="pt-open-analysis">' + (editable ? 'Kodieren' : 'Ansehen') + '</button></div>';
}

function railHtml(p) {
    const subject = paperSubject(p);
    if (canEdit() && paperIdentityRequired(p) && !paperIdentityReady(p))
        return '<div class="pt-rail-head"><h2 class="pt-rail-title">Bewertung</h2></div>' +
            '<p class="pt-muted pt-read-only-note">Dieses Paper ist noch nicht an ein Werk und eine genaue Fassung gebunden. Bewerten ist erst nach der bibliografischen Zuordnung möglich.</p>';
    if (railStep === 'analysis' && analysisStepOffered()) return analysisStepHtml(p, subject);
    const editable = railEditable(p, subject);
    const record = editable ? workingDecisionRecord() : (subject.record || null);
    // an untouched empty draft has no decision yet
    const untouched = subject.kind === 'empty' && !work.dirty;
    let h = '<div class="pt-rail-head"><h2 class="pt-rail-title">' + (editable || record || !peerKeysFor(p).length ? 'Bewertung' : 'Andere Bewertungen') + '</h2>';
    const draft = drafts[draftKey(p.id)];
    let provenance = provenanceLine(p, subject);
    // in Bearbeiten the mark beside the decision states the unsaved draft; the line keeps
    // who decided and says that it was changed, so it never claims a saved state the
    // draft no longer has, and an empty draft has no one yet
    if (editable && work.dirty) provenance = subject.kind === 'empty' ? '' : provenance.replace(/, gespeichert (.+)$/, ' vom $1') + ', geändert';
    else if (recordUnsaved(p)) provenance = provenance.replace(/, gespeichert (.+)$/, ' vom $1') + ', nicht gespeichert';
    else if (!editable && canEditAvailableDraft(draft)) provenance += ', Änderungen in Bearbeiten nicht gespeichert';
    // a pencil, not a dot, since dots beside it stand for categories
    if (editable && work.dirty || recordUnsaved(p)) h += '<span class="pt-save-mark is-dirty" role="img" aria-label="Nicht gespeichert" title="Nicht gespeichert">' +
        '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M10.8 2.7l2.5 2.5-7.6 7.6-3.2.7.7-3.2z"/></svg></span>';
    else if (subject.kind === 'own' && !acceptanceMode) h += '<span class="pt-save-mark is-saved" role="img" aria-label="Gespeichert" title="Gespeichert">' +
        '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3 8.5l3.2 3L13 4.5"/></svg></span>';
    h += '</div>';
    const verdict = expertAdoptedExclusion(record);
    if (verdict) h += verdictLineHtml(record);
    if (provenance) h += '<div class="pt-provenance-row"><p class="pt-provenance" id="pt-provenance">' + EC.escapeHtml(provenance) + '</p>' +
        (record && expertWithoutPins(record) ? '<details class="pt-help pt-help--float"><summary aria-label="Grundlage der Kategorien" title="Grundlage der Kategorien">i</summary>' +
            '<p>Expert:innen-Urteil, ohne Textbeleg. Zu keiner Kategorie ist eine Textstelle markiert.</p></details>' : '') + '</div>';
    h += textBasisHtml(subject, editable, record);
    h += '<div class="pt-rail-body">';
    if (editable || (record && !untouched) || peerKeysFor(p).length) {
        // while editing in an agent session, a set category without its Paper Beleg is marked at the toggle itself
        const unbelegt = editable && record && pinsRequiredForRecord(record, !!(work && work.derivedFromExpert))
            ? paperEvidenceMissing(record.categories || {}, record.evidence, record.evidence_basis || {}) : [];
        h += judgementTableHtml(p, untouched && !editable ? null : record, editable, unbelegt);
    }
    if (editable) h += '<div class="pt-cat-def" id="pt-cat-def" role="note" hidden></div>';
    if (record && verdict) {
        if (editable) h += '<details class="pt-verdict-edit" id="pt-verdict-edit"' + (verdictEditOpenFor === p.id ? ' open' : '') +
            '><summary>Ausschluss ändern</summary>' + overrideHtml(record, editable) + reasonChipsHtml(record, editable) + '</details>';
        h += evidenceRowsHtml(record, editable);
        h += analysisEntryHtml(record, editable);
    } else if (record) {
        h += decisionWhyHtml(record, untouched);
        h += overrideHtml(record, editable);
        if (record.decision === 'Exclude') h += reasonChipsHtml(record, editable);
        h += evidenceRowsHtml(record, editable);
        h += analysisEntryHtml(record, editable);
    }
    h += referenceProposalsHtml(p, subject);
    h += othersPendingHtml(p);
    if (subject.kind === 'own' && isGovernedRecord(subject.record) && (runActor === 'agent' || acceptanceMode)) h += provenanceHtml(subject.record);
    h += '</div>';
    h += dockHtml(p, subject, editable);
    return h;
}

// The saved records of the other reviewers for this paper, as loaded at startup. The
// own Kürzel is left out because its record is the subject of the panel above.
function peerKeysFor(p) {
    // in the order of the assignment, since the files arrive in any order
    const rank = function(key) { return assignment ? assignment.reviewers.findIndex(function(r) { return r.key === key; }) : 0; };
    return Object.keys(peerTracks).filter(function(key) {
        return key !== state.reviewer && peerTracks[key].records[p.id];
    }).sort(function(a, b) { return rank(a) - rank(b); });
}

// Where the next button leads: an open paper of the visible list, else a disputed one.
function nextKind() {
    const others = visibleRows().filter(function(row) { return row.index !== state.index; });
    if (acceptanceMode || state.statusFilter !== 'uneinig' && others.some(function(row) { return !isDone(row.paper); })) return 'offen';
    return others.some(function(row) { return isDisputed(row.paper); }) ? 'uneinig' : '';
}

function nextButtonHtml() {
    const kind = nextKind();
    return kind ? '<button type="button" class="pt-next-btn" id="pt-next" data-next="' + kind + '">' +
        (acceptanceMode ? 'Anderer Abnahmefall' : (kind === 'offen' ? 'Nächstes offen' : 'Nächste Uneinigkeit')) + ' &rarr;</button>' : '';
}

function bindNextButton() {
    const button = document.getElementById('pt-next');
    if (button) button.addEventListener('click', function() { gotoNext(button.dataset.next); });
}

// The list filters decide what comes next, so the button follows them.
function refreshNextButton() {
    const slot = document.getElementById('pt-next-slot');
    if (!slot) return;
    slot.innerHTML = nextButtonHtml();
    bindNextButton();
}

function dockHtml(p, subject, editable) {
    let h = '<div class="pt-action-dock">';
    const saving = canEdit() && !acceptanceMode;
    // discarding stands in the line above, so saving keeps its place
    h += '<div class="pt-dock-note">';
    if (saving) h += '<p class="pt-actions-hint" id="pt-actions-hint">' + EC.escapeHtml(dockHintText(p)) + '</p>';
    if (editable && work.dirty) h += '<button type="button" class="pt-link-btn" id="pt-discard" aria-label="Änderungen verwerfen" title="Änderungen verwerfen">Verwerfen</button>';
    h += '</div><div class="pt-actions"><span class="pt-spacer"></span>';
    if (saving) h += saveButtonHtml(p);
    h += '<span id="pt-next-slot">' + nextButtonHtml() + '</span></div>';
    return h + '</div>';
}

// ---- analysis coding step (FR-14, ADR-026) ----
// The Include analysis coding is its own step of the rail, so the assessment itself
// fits one screen. Every value is a closed selection from the frozen vocabulary; labels
// come from docs/data/analysis_fields.json and stored values stay the controlled codes.

function anValueLabel(f, value) {
    if (f.name === 'Studientyp') return anStudyTypeLabels[value] || value;
    return (f.value_labels && f.value_labels[value]) || value;
}

function analysisStepHtml(p, subject) {
    const editable = railEditable(p, subject);
    const record = editable ? workingDecisionRecord() : subject.record;
    let h = '<div class="pt-rail-head"><h2 class="pt-rail-title">Analysekodierung</h2>' +
        '<button type="button" class="pt-link-btn" id="pt-close-analysis">Zurück zur Bewertung</button></div>';
    h += '<div class="pt-rail-body pt-rail-scrollable">' + analysisPanelHtml(record, !editable) + '</div>';
    h += dockHtml(p, subject, editable);
    return h;
}

function analysisPanelHtml(dec, readOnly) {
    if (!dec || dec.decision !== 'Include') return '';
    if (!anFields.length) return '<p class="pt-muted">Analysefeld-Vokabular nicht geladen.</p>';
    const rawAnalysis = readAnalysis(dec);
    const a = sanitizeAnalysis(rawAnalysis, dec.text_source), fv = a.fields, uv = a.undecidable;
    const req = analysisRequirements(dec);
    let h = '<div class="pt-anpanel">';
    h += anFieldHtml({ name: 'Studientyp', label: 'Studientyp', multi: false, values: anStudyTypes, no_undec: true }, fv.Studientyp, false, !!readOnly);
    anFields.forEach(function(f) {
        if (f.name === 'AN_Coding_Basis') {
            h += '<div class="pt-an-field" data-an-field="AN_Coding_Basis"><span class="pt-an-label">' + EC.escapeHtml(f.label || f.name) +
                '</span> <span class="pt-an-fixed">' + EC.escapeHtml(anValueLabel(f, fv.AN_Coding_Basis) || 'keine lesbare Textquelle') + '</span></div>';
            return;
        }
        const effective = FULLTEXT_FIELDS.indexOf(f.name) !== -1 && fv.AN_Coding_Basis === 'Fulltext'
            ? Object.assign({}, f, { optional: false, hint: fulltextHint(f.name, a) }) : f;
        h += anFieldHtml(effective, fv[f.name], !!uv[f.name], !!readOnly);
    });
    const expectedBasis = expectedCodingBasis(dec.text_source);
    if (!readOnly && expectedBasis && rawAnalysis.fields.AN_Coding_Basis !== expectedBasis)
        h += '<button type="button" class="pt-btn pt-btn-sm pt-an-fix-basis">Kodierbasis aus Textquelle übernehmen</button>';
    if (!req.ok) h += '<p class="pt-an-status">Offen: ' + EC.escapeHtml(req.missing.map(function(name) {
        const f = anField(name);
        return f ? (f.label || name) : name;
    }).join(', ')) + '</p>';
    return h + '</div>';
}

function anFieldHtml(f, value, undecidable, readOnly) {
    let h = '<div class="pt-an-field" data-an-field="' + EC.escapeHtml(f.name) + '">';
    h += '<div class="pt-an-field-head"><span class="pt-an-label" id="pt-an-label-' + EC.escapeHtml(f.name) + '">' + EC.escapeHtml(f.label || f.name) + '</span>';
    if (f.optional) h += '<span class="pt-an-optional">optional</span>';
    if (f.hint) h += '<span class="pt-an-hint">' + EC.escapeHtml(f.hint) + '</span>';
    h += '</div>';
    if (f.free_text) {
        h += '<textarea class="pt-an-notes" data-an-free="' + EC.escapeHtml(f.name) + '" rows="2" aria-labelledby="pt-an-label-' + EC.escapeHtml(f.name) + '" ' +
            (readOnly ? 'readonly ' : '') + 'placeholder="Notizen">' + EC.escapeHtml(value || '') + '</textarea></div>';
        return h;
    }
    const sel = f.multi ? (Array.isArray(value) ? value : []) : (value ? [value] : []);
    h += '<div class="pt-an-opts" role="group" aria-labelledby="pt-an-label-' + EC.escapeHtml(f.name) + '">';
    (f.values || []).forEach(function(v) {
        const on = sel.indexOf(v) !== -1;
        const definition = f.value_definitions && f.value_definitions[v];
        h += '<button type="button" class="pt-an-opt' + (on ? ' sel' : '') + '"' +
            ' data-an-field="' + EC.escapeHtml(f.name) + '" data-an-value="' + EC.escapeHtml(v) + '"' +
            ' data-an-multi="' + (f.multi ? '1' : '0') + '"' + (definition ? ' title="' + EC.escapeHtml(definition) + '"' : '') +
            ' aria-pressed="' + (on ? 'true' : 'false') + '"' + (readOnly ? ' disabled' : '') + '>' + EC.escapeHtml(anValueLabel(f, v)) + '</button>';
    });
    if (!f.no_undec)
        h += '<button type="button" class="pt-an-opt pt-an-undec' + (undecidable ? ' sel' : '') + '" data-an-undec="' + EC.escapeHtml(f.name) +
            '" aria-pressed="' + (undecidable ? 'true' : 'false') + '"' + (readOnly ? ' disabled' : '') + '>nicht entscheidbar</button>';
    h += '</div></div>';
    return h;
}

// Focus survives a re-render: the element is found again by a stable key.
function focusKey(el) {
    if (!el || !el.closest || !el.closest('#prisma-root')) return null;
    if (el.id) return '#' + el.id;
    if (el.dataset.window) return '[data-window="' + el.dataset.window + '"][data-entry="' + el.dataset.entry + '"]';
    if (el.dataset.filter) return '[data-filter="' + el.dataset.filter + '"]';
    if (el.dataset.status) return '.pt-nav [data-status="' + el.dataset.status + '"]';
    if (el.classList.contains('pt-nav-item')) return '.pt-nav-item[data-i="' + el.dataset.i + '"]';
    if (el.dataset.anFree) return '[data-an-free="' + el.dataset.anFree + '"]';
    if (el.name && el.closest('.pt-code-form')) return '.pt-code-form[data-group="' + el.closest('.pt-code-form').dataset.group + '"] [name="' + el.name + '"]';
    if (el.dataset.anUndec) return '[data-an-undec="' + el.dataset.anUndec + '"]';
    if (el.dataset.anField && el.dataset.anValue) return '[data-an-field="' + el.dataset.anField + '"][data-an-value="' + el.dataset.anValue + '"]';
    if (el.dataset.reason) return '[data-reason="' + el.dataset.reason + '"]';
    if (el.dataset.cat && el.classList.contains('category-chip')) return '.category-chip[data-cat="' + el.dataset.cat + '"]';
    return null;
}

function refreshAssess() {
    const col = document.getElementById('pt-assess-col');
    if (!col) return;
    const p = papers[state.index];
    const table = col.querySelector('.pt-judgements-scroll'), left = table ? table.scrollLeft : 0;
    keepInput(function() {
        col.innerHTML = railHtml(p);
        if (left && col.querySelector('.pt-judgements-scroll')) col.querySelector('.pt-judgements-scroll').scrollLeft = left;
        bindAssess(p);
        refreshAnnotations();
        refreshSaveGate();
    });
}

// The dock carries the save action; it is refreshed without re-rendering the rail.
function refreshSaveGate() {
    const current = document.getElementById('pt-record');
    const p = papers[state.index];
    if (!current || !p) return;
    const hadFocus = document.activeElement === current;
    current.outerHTML = saveButtonHtml(p);
    const hint = document.getElementById('pt-actions-hint');
    if (hint) hint.textContent = dockHintText(p);
    const record = document.getElementById('pt-record');
    if (record) {
        record.addEventListener('click', saveCurrent);
        if (hadFocus) record.focus();
    }
}

function attachAnalysisStep(col) {
    if (!canEdit()) return;
    const panel = col.querySelector('.pt-anpanel');
    if (!panel) return;
    function cur() {
        const a = readAnalysis({ analysis: work.analysis });
        return { fields: JSON.parse(JSON.stringify(a.fields)), undecidable: JSON.parse(JSON.stringify(a.undecidable)) };
    }
    function persist(next) {
        const coded = sanitizeAnalysis(next, workingTextSource());
        // A coding edit in the panel is coded under the loaded vocabulary.
        if (anVocabVersion) coded.codebook_version = anVocabVersion;
        work.analysis = coded;
        markDirty();
    }
    panel.querySelectorAll('.pt-an-opt[data-an-value]').forEach(function(btn) {
        btn.addEventListener('click', function() {
            const name = btn.dataset.anField, val = btn.dataset.anValue, multi = btn.dataset.anMulti === '1';
            const st = cur();
            delete st.undecidable[name];
            if (multi) {
                const arr = Array.isArray(st.fields[name]) ? st.fields[name] : [];
                if (val === 'None') st.fields[name] = arr.length === 1 && arr[0] === 'None' ? [] : ['None'];
                else {
                    const withoutNone = arr.filter(function(x) { return x !== 'None'; });
                    const at = withoutNone.indexOf(val);
                    if (at === -1) withoutNone.push(val); else withoutNone.splice(at, 1);
                    st.fields[name] = withoutNone;
                }
            } else {
                st.fields[name] = st.fields[name] === val ? undefined : val; // single-select toggles off on re-click
            }
            persist(st); refreshAssess();
        });
    });
    panel.querySelectorAll('[data-an-undec]').forEach(function(btn) {
        btn.addEventListener('click', function() {
            const name = btn.dataset.anUndec;
            const st = cur();
            if (st.undecidable[name]) delete st.undecidable[name];
            else { st.undecidable[name] = true; delete st.fields[name]; }
            persist(st); refreshAssess();
        });
    });
    const fixBasis = panel.querySelector('.pt-an-fix-basis');
    if (fixBasis) fixBasis.addEventListener('click', function() { persist(cur()); refreshAssess(); });
    const notes = panel.querySelector('[data-an-free]');
    if (notes) notes.addEventListener('input', function() {
        const st = cur();
        st.fields[notes.dataset.anFree] = notes.value;
        persist(st); // no re-render: keep the caret in the textarea
        refreshSaveGate();
    });
}

// ---- handlers ----
function attachScreening(p) {
    let el = surfaceEl(); if (!el) return;

    bindCorpusItems();
    bindFilters();
    const recordButton = document.getElementById('pt-record');
    if (recordButton) recordButton.addEventListener('click', saveCurrent);

    // Reading-column layer toggle (full text / knowledge distillate).
    el.querySelectorAll('.pt-layer-btn').forEach(function(b) {
        b.addEventListener('click', function() { setReadMode(b.dataset.mode); });
    });

    // debounce the two searches: each keystroke otherwise re-scans the full corpus index
    // or rebuilds the whole reading document, which janks on long full texts.
    const debounce = function(fn, ms) {
        let t;
        const wrapped = function() { clearTimeout(t); t = setTimeout(fn, ms); };
        wrapped.cancel = function() { clearTimeout(t); };
        return wrapped;
    };

    const cq = document.getElementById('pt-corpus-q');
    if (cq) {
        const runCorpus = debounce(function() {
            if (corpusQuery.trim() && !corpusIndex) loadCorpusIndex().then(refreshCorpusList);
            else refreshCorpusList();
            if (corpusQuery.trim() && corpusIndex) announce(visibleRows().length + ' Ergebnisse');
        }, 150);
        cq.addEventListener('input', function() { corpusQuery = cq.value; runCorpus(); });
    }

    // in-text search: Enter steps forward, Shift+Enter back; typing opens light suggestion bar
    const intext = document.getElementById('pt-intext');
    if (intext) {
        const runIntext = debounce(function() { applyInText(intext.value); }, 120);
        intext.addEventListener('input', function() {
            inTextAcOpen = true;
            inTextAcIndex = -1;
            renderInTextAc(intext.value);
            runIntext();
        });
        intext.addEventListener('blur', function() {
            inTextAcOpen = false;
            renderInTextAc('');
        });
        intext.addEventListener('keydown', function(e) {
            const ac = document.getElementById('pt-intext-ac');
            const items = ac && !ac.hidden ? ac.querySelectorAll('.pt-ac-item[data-ac-term]') : [];
            if (e.key === 'Escape' && ac && !ac.hidden) {
                e.preventDefault();
                inTextAcOpen = false;
                renderInTextAc('');
                return;
            }
            if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && items.length) {
                e.preventDefault();
                if (e.key === 'ArrowDown') inTextAcIndex = (inTextAcIndex + 1) % items.length;
                else inTextAcIndex = (inTextAcIndex - 1 + items.length) % items.length;
                renderInTextAc(intext.value);
                return;
            }
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (items.length && inTextAcIndex >= 0 && items[inTextAcIndex]) {
                const picked = items[inTextAcIndex].dataset.acTerm || '';
                intext.value = picked;
                inTextAcOpen = false;
                renderInTextAc('');
                rememberSearchTerm(picked);
                runIntext.cancel();
                applyInText(picked);
                refreshInTextQuick();
                return;
            }
            inTextAcOpen = false;
            renderInTextAc('');
            const query = intext.value.trim();
            if (query.length >= 2) rememberSearchTerm(query);
            if (query !== appliedInTextQuery) {
                runIntext.cancel();
                applyInText(query);
                refreshInTextQuick();
            } else if (docMarks.length) setActiveMark(docMarkIdx + (e.shiftKey ? -1 : 1));
        });
    }
    bindInTextQuick(document.getElementById('pt-intext-quick'));
    const prev = document.getElementById('pt-intext-prev');
    if (prev) prev.addEventListener('click', function() { if (docMarks.length) setActiveMark(docMarkIdx - 1); });
    const next = document.getElementById('pt-intext-next');
    if (next) next.addEventListener('click', function() { if (docMarks.length) setActiveMark(docMarkIdx + 1); });
    const pinHit = document.getElementById('pt-pin-hit');
    if (pinHit) pinHit.addEventListener('click', function() {
        if (!docMarks.length || !railEditable(p, paperSubject(p))) return;
        const m = docMarks[docMarkIdx];
        openPinMenu(m.textContent, snippetAround(m, m.textContent), m);
    });

    // text-selection pinning in the reading column
    const doc = document.getElementById('pt-doc');
    if (canEdit() && doc) {
        // a passage dragged beyond the text ends where the text ends
        doc.addEventListener('mousedown', function() {
            document.addEventListener('mouseup', function(e) { if (!doc.contains(e.target)) choosePassage(); }, { once: true });
        });
        doc.addEventListener('mouseup', choosePassage);
        function choosePassage() {
            if (!railEditable(p, paperSubject(p))) return;
            const sel = window.getSelection ? window.getSelection() : null;
            if (!sel || sel.isCollapsed) return;
            const selected = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
            if (selected && doc.contains(selected.startContainer) !== doc.contains(selected.endContainer)) {
                // where one paragraph is the limit, it is the one in which the passage lies
                const inside = doc.contains(selected.startContainer) ? selected.startContainer : selected.endContainer;
                const edge = project ? (inside.nodeType === 3 ? inside.parentElement : inside).closest(TEXT_BLOCK) : doc;
                if (inside === selected.startContainer) selected.setEnd(edge, edge.childNodes.length);
                else selected.setStart(edge, 0);
            }
            const range = selected && doc.contains(selected.startContainer) && doc.contains(selected.endContainer) ? wholeWordRange(selected) : selected;
            const text = range ? range.toString().trim() : '';
            if (text.length < 2) return;
            const block = function(node) { return (node.nodeType === 3 ? node.parentElement : node).closest(TEXT_BLOCK); };
            // the exchange with a vault quotes from one paragraph, so the standalone page stores nothing longer
            const problem = text.length > 400 ? 'Bitte höchstens 400 Zeichen markieren.' :
                project && block(range.startContainer) !== block(range.endContainer) ? 'Bitte nur innerhalb eines Absatzes markieren.' : '';
            if (problem) {
                const bar = document.getElementById('pt-annotations');
                bar.hidden = false;
                bar.querySelector('[aria-live]').textContent = problem;
                return;
            }
            const refused = document.querySelector('#pt-annotations [aria-live]');
            if (refused && /^Bitte /.test(refused.textContent)) refused.textContent = '';
            // the marked passage on screen is the one that will be stored
            sel.removeAllRanges();
            sel.addRange(range);
            openPinMenu(text.slice(0, 80), text, range);
        }
    }

    bindAssess(p);
}

function bindAssess(p) {
    document.querySelectorAll('.pt-code-form').forEach(function(form) {
        // the message of a refused category would otherwise block the next attempt
        form.noValidate = true;
        form.onsubmit = function(e) {
            e.preventDefault();
            const problem = EC.addCode(form.elements.label.value.trim(), form.dataset.group);
            applyCategorySchema();
            if (!problem) {
                const label = form.elements.label.value.trim();
                renderScreening();
                focusCategory(ALL_CATS.find(function(c) { return CAT_LABELS[c] === label; }));
                return;
            }
            // the attempt may have taken over categories of another window
            refreshCorpusList();
            refreshAssess();
            const input = document.querySelector('.pt-code-form[data-group="' + form.dataset.group + '"]').elements.label;
            input.setCustomValidity(problem);
            input.reportValidity();
            input.oninput = () => input.setCustomValidity('');
        };
    });
    const col = document.getElementById('pt-assess-col'); if (!col) return;
    const subject = paperSubject(p);
    const editable = railEditable(p, subject);
    bindNextButton();
    const showOthers = col.querySelector('#pt-show-peers');
    if (showOthers) showOthers.addEventListener('click', function() {
        othersRequested = !othersRequested;
        refreshCorpusList(); refreshAssess();
        document.getElementById('pt-judgements').focus();
    });
    const openAnalysis = col.querySelector('#pt-open-analysis');
    if (openAnalysis) openAnalysis.addEventListener('click', function() {
        railStep = 'analysis'; refreshAssess();
        const back = document.getElementById('pt-close-analysis'); if (back) back.focus();
    });
    const closeAnalysis = col.querySelector('#pt-close-analysis');
    if (closeAnalysis) closeAnalysis.addEventListener('click', function() {
        railStep = 'assess'; refreshAssess();
        const entry = document.getElementById('pt-open-analysis'); if (entry) entry.focus();
    });
    if (!editable) return;
    bindCategoryDefinitions(col);
    const verdictEdit = col.querySelector('#pt-verdict-edit');
    if (verdictEdit) verdictEdit.addEventListener('toggle', function() { verdictEditOpenFor = verdictEdit.open ? p.id : null; });
    attachAnalysisStep(col);
    const discard = col.querySelector('#pt-discard');
    if (discard) discard.addEventListener('click', function() { discardDraft(p); document.getElementById('pt-judgements').focus({ preventScroll: true }); announce('Änderungen verworfen.'); });

    col.querySelectorAll('.pt-dim .category-chip').forEach(function(btn) {
        btn.addEventListener('click', function() {
            const c = btn.dataset.cat;
            const before = deriveDecision(work.cats);
            // on and off; a teilweise set by a pin is raised to ja
            const next = catLevel(work.cats[c]) === 2 ? 0 : 2;
            if (next) work.cats[c] = next; else delete work.cats[c];
            // an override opposes the current derivation; if a step flips the derived
            // decision, the override and its justification no longer apply
            if (deriveDecision(work.cats) !== before) { work.override = false; work.overrideReason = null; }
            markDirty();
            refreshAssess();
        });
    });
    col.querySelectorAll('.pt-evid-x').forEach(function(btn) {
        btn.addEventListener('click', function() { unpinEvidence(btn.dataset.cat, parseInt(btn.dataset.i, 10)); });
    });
    col.querySelectorAll('.pt-reason-chip').forEach(function(btn) {
        btn.addEventListener('click', function() { work.reason = btn.dataset.reason; markDirty(); refreshAssess(); });
    });
    const ov = col.querySelector('#pt-override');
    if (ov) ov.addEventListener('change', function() {
        work.override = ov.checked;
        if (!ov.checked) work.overrideReason = null;
        markDirty();
        refreshAssess();
    });
    const ovr = col.querySelector('#pt-override-reason');
    if (ovr) ovr.addEventListener('input', function() { work.overrideReason = ovr.value; markDirty(); syncDockHint(p); });
}

// Typing keeps the caret: only the hint and the save gate are refreshed.
function syncDockHint(p) {
    const hint = document.getElementById('pt-actions-hint');
    if (hint) hint.textContent = dockHintText(p);
    refreshSaveGate();
}

// Moves to the first thing the save gate is waiting for: an unbelegt category, else the
// exclusion reasons.
function focusFirstGap() {
    const target = document.querySelector('#pt-assess-col .pt-chip-unbelegt') ||
        (document.getElementById('pt-actions-hint') && /Ausschlussgrund/.test(document.getElementById('pt-actions-hint').textContent)
            ? document.querySelector('#pt-assess-col .pt-reason-chip') : document.querySelector('#pt-assess-col #pt-override-reason'));
    if (!target) return;
    target.focus();
    target.classList.remove('pt-gap-flash');
    void target.offsetWidth; // restart the cue on a repeated click
    target.classList.add('pt-gap-flash');
}

// The one save action: a draft over no record, an expert prefill or an own record
// writes the reviewer's decision record.
function saveCurrent() {
    const p = papers[state.index];
    if (!p || !canEdit()) return Promise.resolve(false);
    const gate = saveGate(p);
    if (!gate.ok) {
        syncDockHint(p);
        announce(gate.storage || gate.reasons[0] || gate.label);
        const choice = localConflicts[draftKey(p.id)] && document.querySelector('[data-window]');
        if (choice) choice.focus(); else focusFirstGap();
        return Promise.resolve(false);
    }
    if (gate.mode === 'file') return save().then(function(ok) { refreshAssess(); return ok; });
    return Promise.resolve(commit());
}

function expertDerivation(p) {
    const item = {
        id: 'expert:' + p.id,
        type: 'consolidated_expert_assessment',
        reference: 'docs/data/research_vault_v2.json#' + p.id + '.human',
        mapping: '1=ja'
    };
    const fingerprint = EC && EC.getCorpusFingerprint ? EC.getCorpusFingerprint() : null;
    const hex = String(fingerprint || '').replace(/^sha256:/, '');
    if (/^[0-9a-f]{64}$/i.test(hex)) item.sha256 = hex;
    return item;
}

const WORK_ID_PATTERN = /^work:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VERSION_ID_PATTERN = /^version:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// A human record written by PRISM carries the embedded contract of schema 0.5: who
// screened, on which paper, derived from what, and a curated baseline without events.
// A record seeded from the expert decision is a legacy import, never a verification.
function attachHumanContract(record, p, seededFromExpert) {
    const key = record.reviewer;
    const annotationId = key + ':' + p.id;
    const source = { id: 'paper:' + p.id, type: 'paper', reference: p.id };
    if (WORK_ID_PATTERN.test(record.work_id || '')) source.work_id = record.work_id;
    if (VERSION_ID_PATTERN.test(record.version_id || '')) source.version_id = record.version_id;
    if (record.version_type) source.version_type = record.version_type;
    record.provenance = {
        annotation_id: annotationId,
        annotation_type: 'screening_decision',
        actors: [{ id: key, type: 'person', roles: ['screening'] }],
        activities: [{
            id: p.id + ':prism-screening', type: 'screening', run_id: sessionActivityId(),
            method: seededFromExpert ? 'prism_confirmation_of_consolidated_expert_assessment' : 'prism_human_screening',
            prompt: { status: 'not_applicable', value: 'not_applicable' },
            model: { status: 'not_applicable', value: 'not_applicable' },
            associated_actor_ids: [key]
        }],
        used_sources: [source],
        derived_from: seededFromExpert ? [expertDerivation(p)] : []
    };
    record.annotations = [{
        annotation_id: annotationId, annotation_type: 'screening_decision', at: record.ts,
        actor_ids: [key], body: annotationBody(record)
    }];
    record.active_annotation_id = annotationId;
    record.checks = [];
    record.lifecycle = {
        baseline: { state: 'curated', basis: seededFromExpert ? 'legacy_import' : 'recorded', at: record.ts, actor_ids: [key] },
        state: 'curated',
        events: []
    };
    return record;
}

function commit() {
    if (!canEdit()) return false;
    const p = papers[state.index];
    if (!p) return false;
    if (paperIdentityRequired(p) && !paperIdentityReady(p)) {
        setSaveStatus('error', 'Bewertung nicht gespeichert: Werk- oder Fassungsbindung fehlt.');
        renderData(document.getElementById('pt-data-inline'));
        return false;
    }
    if (!state.reviewer) {
        setSaveStatus('needs-reviewer', 'Kürzel festlegen, bevor gespeichert wird.');
        focusDataInline(); return false;
    }
    if (!screeningHandle && !trialMode) {
        setSaveStatus('local', 'Arbeitsordner verbinden, bevor gespeichert wird.');
        focusDataInline(); return false;
    }
    if (!trialMode && reviewerFileErrors[state.reviewer]) {
        setSaveStatus('error', 'Bestehende Datei ' + reviewerPath(state.reviewer) + ' wird nicht überschrieben.');
        renderData(document.getElementById('pt-data-inline'));
        return false;
    }
    // the record names the text it was taken on; a commit before the reading has been
    // applied would write text_source none for a paper that has a full text
    if (readingPending) { refreshAssess(); return false; }
    const draft = workingDecisionRecord();
    // The persisted record holds only paper-layer evidence. Knowledge-distillate
    // evidence stays advisory and session-only.
    const nextRecord = {
        categories: work.cats, decision: draft.decision, override: !!work.override,
        reason: draft.reason,
        override_reason: draft.override_reason,
        evidence: paperEvidenceOnly(work.evidence), ts: new Date().toISOString(), reviewer: state.reviewer, actor: runActor,
        text_source: currentTextSource // the paper-layer text the decision was taken on (ADR-027, trAIce M4)
    };
    if (draft.evidence_basis) nextRecord.evidence_basis = draft.evidence_basis;
    bindRecordIdentity(nextRecord, p);
    // An agent Include carries its analysis codes (FR-14, ADR-045); a human Include keeps
    // an analysis part it already had unchanged. A decision that leaves Include drops
    // them (coding rule 1, excluded papers carry no AN codes).
    if (draft.decision === 'Include' && runActor === 'agent') nextRecord.analysis = sanitizeAnalysis(work.analysis || {}, currentTextSource);
    else if (draft.decision === 'Include' && work.analysis !== undefined) nextRecord.analysis = JSON.parse(JSON.stringify(work.analysis));
    if (!recordRequirements(nextRecord).ok) { refreshAssess(); return false; }
    if (runActor === 'human' && !trialMode && !acceptanceMode)
        attachHumanContract(nextRecord, p, !!work.derivedFromExpert);
    const reveals = !othersShown(p) && (peerKeysFor(p).length > 0 || !!machineComparison(p));
    curDec()[p.id] = nextRecord;
    delete drafts[draftKey(p.id)];
    save(p.id);
    corpusQuery = '';
    // the assessments of others appear with this save, so the article stays for the comparison
    if (reveals) { renderScreening(); document.getElementById('pt-judgements').focus(); }
    else gotoNextOpen();
    return true;
}

// "Nächstes offen" follows the visible list: the next paper after the current one
// that is not yet captured, wrapping around once. With nothing open it stays.
function gotoNextOpen() { gotoNext('offen'); }

function gotoNext(kind) {
    focusReadingOnRender = true;
    const rows = visibleRows();
    if (acceptanceMode) {
        const cases = rows.map(function(row) { return row.index; });
        const current = cases.indexOf(state.index);
        if (cases.length) state.index = cases[(current + 1 + cases.length) % cases.length];
        renderScreening();
        return;
    }
    let at = rows.findIndex(function(row) { return row.index === state.index; });
    // a paper that just left the list (saved under Offen) keeps its place: the search
    // continues after it in list order instead of restarting at the top
    if (at === -1 && !corpusQuery.trim()) {
        const here = rowOrder(papers[state.index], state.index);
        const after = rows.findIndex(function(row) { return rowOrder(row.paper, row.index) > here; });
        at = (after === -1 ? rows.length : after) - 1;
    }
    for (let k = 1; k <= rows.length; k++) {
        const row = rows[(at + k + rows.length) % rows.length];
        if (row && row.index !== state.index && (kind === 'uneinig' ? isDisputed(row.paper) : !isDone(row.paper))) {
            state.index = row.index;
            renderScreening();
            return;
        }
    }
    renderScreening();
    announce('Keine offenen Dokumente in dieser Auswahl.');
}

// ---- pin menu (category picker for a selected passage / search hit) ----
// The pin menu is a dialog near the passage: it takes focus on open, traps Tab inside,
// closes on Escape and on a click outside, and restores focus to the trigger on close.
function placePinMenu(menu, anchor) {
    const rect = anchor && typeof anchor.getBoundingClientRect === 'function' ? anchor.getBoundingClientRect() : null;
    menu.style.left = ''; menu.style.top = ''; menu.style.transform = ''; menu.style.maxHeight = ''; menu.style.overflowY = '';
    if (!rect || (!rect.width && !rect.height)) return;
    const width = menu.offsetWidth, height = menu.offsetHeight;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    // below the passage when it fits, else on the side with more room; a menu taller than
    // that room scrolls inside instead of covering the passage (small or zoomed screens)
    const roomBelow = window.innerHeight - rect.bottom - 16, roomAbove = rect.top - 16;
    const placeBelow = height <= roomBelow || roomBelow >= roomAbove;
    const room = Math.max(80, placeBelow ? roomBelow : roomAbove);
    if (height > room) { menu.style.maxHeight = room + 'px'; menu.style.overflowY = 'auto'; }
    const shown = Math.min(height, room);
    const top = placeBelow ? rect.bottom + 8 : Math.max(8, rect.top - shown - 8);
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
    menu.style.transform = 'none';
}

function openPinMenu(term, snippet, anchor) {
    if (!canEdit()) return;
    hideWorkspaceTooltip();
    const position = captureAnchor(document.getElementById('pt-doc'), anchor);
    if (!position) return;
    if (replacingEvidence) {
        const item = replacingEvidence;
        replacingEvidence = null;
        if (work.evidence[item.cat]?.[item.index] === item.ev) {
            Object.assign(item.ev, {anchor:position, term:term.slice(0,80),
                snippet:anchor.nodeType === 1 ? term : anchor.toString().trim(),
                modified_at:new Date().toISOString()});
            window.getSelection()?.removeAllRanges();
            markDirty();
        }
        refreshAssess();
        return;
    }
    pinTerm = term;
    pinSnippet = term.length > 80 && anchor.nodeType === 1 ? term : snippet;
    pinOrigin = state.readMode === 'ai' ? 'ai' : 'human'; // bind the Beleg to the layer the snippet was taken from
    let menu = document.getElementById('pt-pinmenu'); if (!menu) return;
    pinReturnFocus = document.activeElement;
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-modal', 'true');
    menu.setAttribute('aria-label', 'Beleg an eine Kategorie anheften');
    menu.setAttribute('tabindex', '-1');
    let h = '<div class="pt-pinmenu-head"><span class="pt-sub-head">Anheften an</span>' +
        '<button type="button" class="pt-pinmenu-x" id="pt-pinmenu-x" aria-label="Schließen">&times;</button></div>';
    if (pinOrigin === 'ai') h += '<p class="pt-pinmenu-ai">Aus dem LLM-Wissensdestillat. Zählt nicht als Paper-Beleg.</p>';
    h += '<div class="pt-pinmenu-snip">' + EC.escapeHtml((snippet || term).slice(0, 160)) + '</div>';
    h += '<div class="category-chips pt-pinmenu-cats">';
    ALL_CATS.forEach(function(c) { h += categoryChipHtml(c, 0, { compact: true, filter: true }); });
    h += '</div>';
    menu.innerHTML = h;
    menu.hidden = false;
    placePinMenu(menu, anchor);
    menu.querySelector('#pt-pinmenu-x').addEventListener('click', closePinMenu);
    menu.querySelectorAll('.category-chip').forEach(function(btn) {
        btn.addEventListener('click', function() {
            window.getSelection()?.removeAllRanges();
            pinEvidence(btn.dataset.cat, pinTerm, pinSnippet, pinOrigin, position);
            closePinMenu();
        });
    });
    pinKeyHandler = function(e) {
        if (e.key === 'Escape') { e.preventDefault(); closePinMenu(); return; }
        if (e.key !== 'Tab') return;
        const f = menu.querySelectorAll('button');
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    menu.addEventListener('keydown', pinKeyHandler);
    pinOutsideHandler = function(e) { if (!menu.contains(e.target)) closePinMenu(); };
    // registered after the opening event has finished, so the selecting mouseup does not close it
    setTimeout(function() { if (pinOutsideHandler) document.addEventListener('pointerdown', pinOutsideHandler); }, 0);
    const firstCat = menu.querySelector('.category-chip');
    if (firstCat && typeof firstCat.focus === 'function') firstCat.focus();
    else if (typeof menu.focus === 'function') menu.focus();
}

function closePinMenu() {
    let menu = document.getElementById('pt-pinmenu');
    if (pinOutsideHandler) { document.removeEventListener('pointerdown', pinOutsideHandler); pinOutsideHandler = null; }
    if (menu) {
        if (pinKeyHandler) { menu.removeEventListener('keydown', pinKeyHandler); pinKeyHandler = null; }
        menu.hidden = true; menu.innerHTML = '';
        ['role', 'aria-modal', 'aria-label', 'tabindex'].forEach(function(a) { menu.removeAttribute(a); });
    }
    if (pinReturnFocus && typeof pinReturnFocus.focus === 'function' && document.contains(pinReturnFocus)) pinReturnFocus.focus();
    pinReturnFocus = null;
}

// Disclosure text for the report utilities (operator function, no editor surface).
function disc(f) { return (state.disclosure[f] != null) ? state.disclosure[f] : ((HOST.disclosure || {})[f] || ''); }

function disclosureMarkdown() {
    let n = papers.filter(function(p) { return aiProposal(p); }).length;
    const L = [];
    L.push('## AI use disclosure (PRISMA-trAIce / RAISE)', '');
    L.push('Screening of ' + n + ' records used ' + disc('name') + ' (prompt ' + disc('prompt') + ', temperature ' + disc('temperature') + '), date ' + disc('date') + '.');
    L.push('Stage: ' + disc('stage') + '. Reviewer source: ' + (state.reviewer || 'not selected') + '. The application does not infer a two-reviewer consensus.');
    L.push('Performance evaluation (PRISMA-trAIce M9/R2): AI-human agreement is evaluated outside this tool, on the benchmark corpus in the repository (generated/benchmark-results/, replay self-test), not recomputed here over the loaded corpus.');
    L.push('Confidence threshold: ' + disc('threshold') + '. Conflicts of interest: ' + disc('conflicts') + '.');
    const ts = textSourceCounts(curDec());
    L.push('Text sources read by the human reviewer (PRISMA-trAIce M4): raw full text ' + ts.raw + ', abstract ' + ts.abstract +
        (ts.knowledge_doc ? ', knowledge document ' + ts.knowledge_doc : '') + ', no text ' + ts.none + ', unrecorded ' + ts.unrecorded + '.');
    if (disc('limitations')) L.push('Limitations: ' + disc('limitations'));
    L.push('', 'Flow diagram distinguishes AI from human decisions (PRISMA-trAIce R1). Tool identity, prompt, and parameters disclosed per M2/M6.');
    return L.join('\n');
}

// One-time editor setup: reviewer key and local repository folder.

function reviewerKeyFormHtml(value) {
    const rule = '2 bis 12 Zeichen, Buchstaben, Ziffern, _ oder -, Beginn mit Buchstabe.';
    return '<form class="pt-reviewer-setup" id="pt-reviewer-setup" novalidate>' +
        '<label for="pt-reviewer-key"><span class="pt-sr-only">Kürzel</span>' +
        '<input id="pt-reviewer-key" name="reviewer" type="text" required minlength="2" maxlength="12" ' +
        'pattern="[A-Za-z][A-Za-z0-9_-]{1,11}" autocomplete="off" spellcheck="false" title="' + rule + '" ' +
        'aria-describedby="pt-reviewer-help pt-reviewer-error" placeholder="Kürzel" value="' + EC.escapeHtml(value || '') + '"></label>' +
        '<button class="pt-btn pt-reviewer-set" type="submit">Festlegen</button>' +
        '<span class="pt-sr-only" id="pt-reviewer-help">' + rule + '</span>' +
        '<span class="pt-reviewer-error" id="pt-reviewer-error" role="status"></span></form>';
}

// The local server writes only files of assigned reviewers, so the choice is offered as
// those names instead of a free key a typo would turn into a file nobody reads.
function rosterKeys() {
    if (!localServer || !assignment) return [];
    return assignment.reviewers.filter(function(r) { return localServer.reviewers.indexOf(r.key) !== -1 && !reservedKey(r.key); });
}

function reviewerChoiceHtml() {
    return '<div class="pt-reviewer-choice" role="group" aria-label="Wer bewertet?">' +
        '<span class="pt-sync-label">Kürzel</span>' +
        rosterKeys().map(function(r) {
            return '<button type="button" class="pt-btn pt-btn-sm" data-reviewer="' + EC.escapeHtml(r.key) + '"' +
                ' data-tip="Bewertungen speichern in ' + EC.escapeHtml(reviewerPath(r.key)) + '"' +
                (state.reviewer === r.key ? ' aria-pressed="true"' : '') + '>' + EC.escapeHtml(r.label) + '</button>';
        }).join('') + '</div>';
}

// ready states need no standing line; dirty, error, saving and saved states do
function saveStatusShown(kind) { return ['dirty', 'error', 'saving', 'saved'].indexOf(kind) !== -1; }

function statusLineHtml() {
    const show = saveStatusShown(saveStatus.kind);
    return '<p class="pt-save-status pt-save-' + saveStatus.kind + '" id="pt-save-status"' + (show ? '' : ' hidden') + '>' +
        EC.escapeHtml(saveStatus.message) + '</p>';
}

let changingKey = false;

// What each side of a conflict holds, so the choice is not taken blind.
function conflictSideLabel(record) {
    if (!record || !record.decision) return '';
    const parts = [decisionLabel(record.decision)];
    if (record.decision === 'Exclude' && record.reason) parts.push(reasonLabel(record.reason));
    return ': ' + EC.escapeHtml(parts.join(', '));
}

// Names what one version holds and the other does not, so the choice is not taken blind.
function localVersionLabel(entry, other) {
    const version = entry.draft || entry.record, rival = other.draft || other.record || {};
    if (!holdsWork(entry)) return ': Bewertung entfernt';
    const level = function(v, c) { return catLevel((v.cats || v.categories || {})[c]); };
    const state = [entry.draft ? (entry.record ? 'gespeichert ' + decisionLabel(entry.record.decision) + ', darüber ein Entwurf' : 'Entwurf') : decisionLabel(version.decision)], only = [];
    if (version.reason) state.push(reasonLabel(version.reason));
    const why = version.overrideReason || version.override_reason;
    if (version.override) state.push('abweichend eingeschlossen' + (why ? ' „' + String(why).slice(0, 60) + '“' : ''));
    ALL_CATS.forEach(function(c) {
        const has = level(version, c);
        if (has !== level(rival, c)) state.push(CAT_LABELS[c] + ' ' + ['nein', 'teilweise', 'ja'][has]);
        const known = (rival.evidence || {})[c] || [];
        ((version.evidence || {})[c] || []).forEach(function(ev) {
            if (!known.some(function(k) { return sameJudgement(k, ev); }))
                only.push(CAT_LABELS[c] + ' „' + String(ev.snippet || ev.term || '').slice(0, 60) + '“');
        });
    });
    if (only.length) state.push('nur hier ' + only.slice(0, 3).join(', ') + (only.length > 3 ? ' und ' + (only.length - 3) + ' weitere' : ''));
    return ': ' + EC.escapeHtml(state.join(', '));
}

function localConflictHtml(key, mine) {
    const file = localConflicts[key].file;
    if (file) return '<div class="pt-conflict" role="group" aria-label="Widerspruch zwischen Datei und Browser">' +
        '<p>Die Datei enthält eine andere Bewertung zu ' + EC.escapeHtml(paperLabel(key.slice(key.indexOf(':') + 1))) + ' als dieser Browser. Angezeigt wird die aus der Datei. Welche soll bleiben? Die andere wird gelöscht.</p>' +
        '<button type="button" class="pt-btn pt-btn-sm" data-window="mine" data-entry="' + EC.escapeHtml(key) + '">Fassung der Datei' + localVersionLabel(mine, localConflicts[key].theirs) + '</button>' +
        '<button type="button" class="pt-btn pt-btn-sm" data-window="other" data-entry="' + EC.escapeHtml(key) + '">Fassung im Browser' + localVersionLabel(localConflicts[key].theirs, mine) + '</button></div>';
    return '<div class="pt-conflict" role="group" aria-label="Widerspruch zwischen zwei Fenstern">' +
        '<p>Ein anderes Fenster hat die Bewertung zu ' + EC.escapeHtml(paperLabel(key.slice(key.indexOf(':') + 1))) +
        (holdsWork(localConflicts[key].theirs) ? ' ebenfalls geändert.' : ' entfernt.') + ' Deine Fassung ist noch nicht gespeichert. Welche soll bleiben?</p>' +
        '<button type="button" class="pt-btn pt-btn-sm" data-window="mine" data-entry="' + EC.escapeHtml(key) + '">Meine Fassung' + localVersionLabel(mine, localConflicts[key].theirs) + '</button>' +
        '<button type="button" class="pt-btn pt-btn-sm" data-window="other" data-entry="' + EC.escapeHtml(key) + '">Fassung des anderen Fensters' + localVersionLabel(localConflicts[key].theirs, mine) + '</button></div>';
}

function renderData(targetEl) {
    const el = targetEl || document.getElementById('pt-data-inline'); if (!el) return;
    if (acceptanceMode) {
        el.hidden = false;
        el.innerHTML = '<div class="pt-acceptance-status"><strong>Abnahmeansicht</strong>' +
            '<span>Vorgeschlagene Testurteile. Diese Ansicht schreibt keine Forschungsdaten.</span></div>';
        return;
    }
    if (!canEdit()) { el.innerHTML = ''; el.hidden = true; return; }
    el.hidden = false;
    // a key remembered from another setup that the server would refuse is chosen again
    const roster = rosterKeys();
    const unassigned = roster.length && !roster.some(function(r) { return r.key === state.reviewer; });
    if ((!state.reviewer || changingKey || unassigned) && roster.length) {
        el.innerHTML = reviewerChoiceHtml() + statusLineHtml();
        const group = el.querySelector('.pt-reviewer-choice');
        if (changingKey) {
            group.insertAdjacentHTML('beforeend', '<button type="button" class="pt-link-btn pt-key-cancel">Abbrechen</button>');
            group.querySelector('.pt-key-cancel').addEventListener('click', function() { changingKey = false; renderData(el); });
        }
        group.querySelectorAll('[data-reviewer]').forEach(function(btn) {
            btn.addEventListener('click', function() {
                if (!selectReviewer(btn.dataset.reviewer)) return;
                if (assigneeFilterAvailable()) {
                    state.assigneeFilter = state.reviewer;
                    const rows = visibleRows();
                    if (rows.length && !rows.some(function(r) { return r.index === state.index; })) state.index = rows[0].index;
                    saveLocal();
                }
                changingKey = false;
                if (screeningHandle) setConnectedSaveStatus();
                renderData(el);
                renderScreening();
            });
        });
        return;
    }
    if (!state.reviewer || changingKey) {
        el.innerHTML = reviewerKeyFormHtml(changingKey ? state.reviewer : '') + statusLineHtml();
        const form = el.querySelector('#pt-reviewer-setup');
        // a key change can be left without a new key: the button and Escape keep the old one
        const cancelChange = function() { changingKey = false; renderData(el); const again = el.querySelector('.pt-change-key'); if (again) again.focus(); };
        if (changingKey) {
            form.insertAdjacentHTML('beforeend', '<button type="button" class="pt-link-btn pt-key-cancel">Abbrechen</button>');
            form.querySelector('.pt-key-cancel').addEventListener('click', cancelChange);
            form.addEventListener('keydown', function(e) { if (e.key === 'Escape') { e.preventDefault(); cancelChange(); } });
        }
        form.addEventListener('submit', function(e) {
            e.preventDefault();
            const input = el.querySelector('#pt-reviewer-key');
            const wanted = normalizedReviewerKey(input.value);
            if (!wanted || reservedKey(wanted) || !selectReviewer(wanted)) {
                input.setAttribute('aria-invalid', 'true');
                el.querySelector('#pt-reviewer-error').textContent = wanted && reservedKey(wanted)
                    ? 'Dieses Kürzel ist vergeben.' : 'Ungültiges Kürzel.';
                input.focus();
                return;
            }
            changingKey = false;
            renderData(el);
            renderScreening();
        });
        return;
    }

    // with the server as folder the person is the whole setup; the target file stays one
    // hover away and is named again by every save result
    const person = roster.find(function(r) { return r.key === state.reviewer; });
    const identity = person
        ? '<span class="pt-sync-identity" title="' + EC.escapeHtml(reviewerPath(state.reviewer)) + '" data-tip="Zieldatei: ' + EC.escapeHtml(reviewerPath(state.reviewer)) + '">' +
            '<span class="pt-sync-label">Kürzel</span><strong>' + EC.escapeHtml(person.label) + '</strong>' +
            '<code>' + EC.escapeHtml(state.reviewer + '.json') + '</code></span>' +
            '<button type="button" class="pt-link-btn pt-change-key" data-tip="Reviewer-Profil wechseln">Wechseln</button>'
        : '<span class="pt-sync-identity" title="' + EC.escapeHtml(reviewerPath(state.reviewer)) + '" data-tip="Zieldatei: ' + EC.escapeHtml(reviewerPath(state.reviewer)) + '">' +
            '<span class="pt-sync-label">Kürzel</span><strong>' + EC.escapeHtml(state.reviewer) + '</strong>' +
            '<code>' + EC.escapeHtml(reviewerPath(state.reviewer)) + '</code></span>' +
            (trialMode ? '' : '<button type="button" class="pt-link-btn pt-change-key" data-tip="Reviewer-Kürzel ändern">Kürzel ändern</button>');
    let h;
    if (trialMode) {
        const trialLabel = runActor === 'agent' ? 'Agentischer Testlauf' : 'Manueller Testlauf';
        h = project ? '' : '<div class="pt-sync-ready pt-trial-ready">' + identity +
            '<span class="pt-folder-status">' + trialLabel + '</span>' + statusLineHtml() +
            '<button class="pt-btn pt-trial-export" type="button">Testdaten exportieren</button>' +
            '<span class="pt-trial-note">Keine Forschungsdaten werden geschrieben.</span></div>';
    } else if (localServer) {
        // the server is the folder; nothing to choose, only a failed read to retry
        h = '<div class="pt-sync-ready">' + identity +
            (screeningHandle || connecting ? '' : '<button class="pt-btn pt-server-retry" type="button">Erneut verbinden</button>') +
            statusLineHtml() + '</div>';
    } else if (screeningHandle) {
        h = '<div class="pt-sync-ready">' + identity +
            '<span class="pt-folder-status">' + EC.escapeHtml(folderNameLabel()) +
            '<button class="pt-change-folder pt-link-btn" type="button">Ordner ändern</button></span>' + statusLineHtml() + '</div>';
    } else {
        const actionLabel = storedHandleAvailable ? 'Arbeitsordner freigeben' : 'Arbeitsordner wählen';
        h = '<div class="pt-folder-setup">' + identity +
            (fsSupported() ? '<button class="pt-btn pt-folder-action" type="button">' + actionLabel + '</button>' :
                '<span class="pt-sync-browser-note">Speichern braucht einen Chromium-basierten Browser.</span>') +
            statusLineHtml() + '</div>';
    }
    const conflict = reviewerConflicts[state.reviewer];
    if (conflict && !trialMode)
        h += '<div class="pt-conflict" role="group" aria-label="Widerspruch auflösen">' +
            '<button type="button" class="pt-btn pt-btn-sm" data-keep="disk">Dateistand übernehmen' + conflictSideLabel(conflict.disk) + '</button>' +
            '<button type="button" class="pt-btn pt-btn-sm" data-keep="local">Browserstand übernehmen' + conflictSideLabel(conflict.local) + '</button></div>';
    const held = Object.keys(localConflicts);
    if (held.length) {
        const mine = localEntries(serializeAll());
        held.forEach(function(key) { h += localConflictHtml(key, mine[key] || {}); });
    }
    if (secondTabNotice && !trialMode) h += '<p class="pt-save-status pt-save-dirty">' + EC.escapeHtml(secondTabNotice) + '</p>';
    el.innerHTML = h;
    // rare actions of the standalone page stand in its header, so the column begins with the list
    const tools = project ? document.getElementById('page-tools') : el;
    if (project) tools.innerHTML = statusLineHtml() +
        '<button class="pt-trial-export" type="button" title="Bewertungen als Datei sichern oder weitergeben">Exportieren</button>' +
        '<button class="pt-peer-load" type="button" title="Eigene Arbeit fortsetzen oder mit einer anderen Person vergleichen">Datei laden</button>' +
        '<input class="pt-peer-file" type="file" accept=".json,application/json" hidden>' +
        '<details class="pt-help pt-help--float"><summary aria-label="Anleitung" title="Anleitung">i</summary><p>Text markieren und Kategorie wählen. Markierung anklicken, um sie zu bearbeiten. Ein Artikel wird eingeschlossen, wenn in jeder Gruppe mindestens eine Kategorie zutrifft.<br><br>Eingaben bleiben in diesem Browser. Exportieren sichert sie als Datei. Datei laden setzt die eigene Arbeit fort oder zeigt die Bewertung einer anderen Person zum Vergleich, bis die Seite neu geladen wird.</p></details>';
    const exportBtn = tools.querySelector('.pt-trial-export');
    if (exportBtn) exportBtn.addEventListener('click', function() {
        if (project) { exportDialog(); return; }
        download(state.reviewer + '.json', reviewerFileText(state.reviewer), 'application/json');
        setSaveStatus('saved', exportName() + ' als ' + state.reviewer + '.json exportiert.');
    });
    const peerFile = tools.querySelector('.pt-peer-file');
    if (peerFile) {
        tools.querySelector('.pt-peer-load').addEventListener('click', function() { peerFile.click(); });
        peerFile.addEventListener('change', async function() {
            const file = peerFile.files[0];
            if (!file) return;
            let data = null;
            try { if (file.size <= 20000000) data = JSON.parse(await file.text()); }
            catch (e) { data = null; }
            peerFile.value = '';
            openExport(data, file.name);
        });
    }
    const change = el.querySelector('.pt-change-folder');
    if (change) change.addEventListener('click', connectRepo);
    const retry = el.querySelector('.pt-server-retry');
    if (retry) retry.addEventListener('click', connectLocalServer);
    const folderAction = el.querySelector('.pt-folder-action');
    if (folderAction) folderAction.addEventListener('click', storedHandleAvailable ? reconnectRepo : connectRepo);
    const changeKey = el.querySelector('.pt-change-key');
    if (changeKey) changeKey.addEventListener('click', function() {
        changingKey = true;
        renderData(el);
        const input = el.querySelector('#pt-reviewer-key');
        if (input) { input.focus(); input.select(); }
    });
    el.querySelectorAll('[data-window]').forEach(function(btn) {
        // a held key would settle the next conflict unread, since the focus moves there
        btn.addEventListener('keydown', function(e) { if (e.repeat) e.preventDefault(); });
        btn.addEventListener('click', function() {
            if (!resolveLocalConflict(btn.dataset.entry, btn.dataset.window === 'mine')) return;
            save().then(function() { renderData(); focusAfterChoice(); });
            renderScreening();
        });
    });
    el.querySelectorAll('[data-keep]').forEach(function(btn) {
        btn.addEventListener('click', function() {
            // the choice is the decision; writing it at once leaves no state that only
            // the browser holds
            if (resolveReviewerConflict(state.reviewer, btn.dataset.keep)) {
                renderData(el); renderScreening();
                save().then(function() { renderData(el); refreshSaveGate(); });
            }
        });
    });
}

// The file-level contract: a known reviewer schema and a decisions object. Single
// records are checked by recordProblem.
function validateReviewerEnvelope(obj) {
    if (!obj || typeof obj !== 'object') return { ok: false, message: 'Datei enthält kein JSON-Objekt.' };
    if (!isReviewerSchema(obj.schema, 5))
        return { ok: false, message: 'unbekanntes oder fehlendes Reviewer-Schema.' };
    if (!obj.decisions || typeof obj.decisions !== 'object' || Array.isArray(obj.decisions))
        return { ok: false, message: 'Feld "decisions" fehlt oder ist ungültig.' };
    // Additive verification layer (ADR-040): absent in every historical file, and
    // structurally checked where present so a damaged block cannot be silently kept.
    if (Object.prototype.hasOwnProperty.call(obj, 'verifications')) {
        if (!Array.isArray(obj.verifications))
            return { ok: false, message: 'Feld "verifications" ist ungültig.' };
        const badVerification = obj.verifications.find(function(entry) {
            return !entry || typeof entry !== 'object' || !entry.paper_id || !entry.result ||
                !entry.event || typeof entry.event !== 'object' || !entry.event.event_id;
        });
        if (badVerification) return { ok: false, message: 'unvollständiger Verifikationseintrag im Feld "verifications".' };
    }
    return { ok: true };
}

// Strict form for imports and acceptance fixtures: every record must be usable.
function validateReviewerPayload(obj) {
    const envelope = validateReviewerEnvelope(obj);
    if (!envelope.ok) return envelope;
    const ids = Object.keys(obj.decisions);
    const unknown = ids.filter(function(id) { return recordProblem(id, obj.decisions[id], obj.schema) === 'unbekannte Paper-ID'; });
    if (unknown.length) return { ok: false, message: 'unbekannte Paper-IDs: ' + unknown.slice(0, 5).join(', ') + (unknown.length > 5 ? ' …' : '') };
    for (let i = 0; i < ids.length; i++) {
        const problem = recordProblem(ids[i], obj.decisions[ids[i]], obj.schema);
        if (problem) return { ok: false, message: problem + ' bei Paper ' + ids[i] + '.' };
    }
    return { ok: true };
}

// Quote a CSV cell only when it carries a comma, quote, or newline; any of those
// in reason/source/title would otherwise shift the columns.
function csvCell(v) {
    let s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function decisionLogCsv() {
    let rows = [['id', 'title', 'human_decision', 'human_source', 'ai_decision', 'divergent', 'reason', 'evidence_count', 'text_source']];
    // the log documents the current reviewer's session; the seed perspective has no
    // UI since ADR-021 and would otherwise replace the reviewer's decisions here
    papers.forEach(function(p) {
        let h = humanDecision(p, state.reviewer), a = aiProposal(p);
        let rec = curDec()[p.id];
        rows.push([p.id, p.title || '', h ? h.decision : '', h ? h.source : '',
            a ? a.decision : '', divergent(h, a) ? 'yes' : 'no', (h && h.reason) ? h.reason : '', evidenceCount(rec),
            (rec && rec.text_source) || '']);
    });
    return rows.map(function(r) { return r.map(csvCell).join(','); }).join('\n');
}


// Per-source counts of the current reviewer's records (trAIce M4, input data). A record
// written before schema 0.3 carries no text_source and counts as 'unrecorded'.
// knowledge_doc is a historical value: the superseded raw-from-clone build wrote it for a
// decision taken on the served distillate. It is counted as itself rather than as
// unrecorded, so a migrated file keeps saying what its reviewer actually read.
function textSourceCounts(decisions) {
    const out = { raw: 0, abstract: 0, knowledge_doc: 0, none: 0, unrecorded: 0 };
    Object.keys(decisions || {}).forEach(function(pid) {
        const s = decisions[pid] && decisions[pid].text_source;
        if (s === 'raw' || s === 'abstract' || s === 'knowledge_doc' || s === 'none') out[s]++; else out.unrecorded++;
    });
    return out;
}

// Deterministic reconciliation record over reviewer payloads (plan B3, trAIce M8). Pure:
// the payloads are read and copied, never mutated; the output is independent of input
// order (reviewers and papers sorted) and carries both source records verbatim plus an
// empty consensus slot, which the human consensus session fills outside this function.
function reconcileReviewers(payloads) {
    const byRev = {};
    (payloads || []).forEach(function(pl) {
        if (!pl || typeof pl !== 'object' || !pl.decisions) return;
        const key = String(pl.reviewer || '').trim();
        if (!key || key === SEED) return;
        if (byRev[key]) throw new Error('duplicate reviewer key: ' + key); // last-wins would make the result order-dependent
        byRev[key] = pl.decisions;
    });
    const reviewers = Object.keys(byRev).sort();
    const seen = {};
    reviewers.forEach(function(r) { Object.keys(byRev[r]).forEach(function(pid) { seen[pid] = true; }); });
    const out = {}, summary = { agree: 0, divergent: 0, single: 0 };
    Object.keys(seen).sort().forEach(function(pid) {
        const records = {}, decisions = [];
        reviewers.forEach(function(r) {
            const d = byRev[r][pid];
            if (!d) return;
            records[r] = JSON.parse(JSON.stringify(d));
            decisions.push(d.decision);
        });
        const status = decisions.length < 2 ? 'single'
            : (decisions.every(function(x) { return x === decisions[0]; }) ? 'agree' : 'divergent');
        summary[status]++;
        out[pid] = { status: status, records: records, consensus: null };
    });
    return { schema: FORMAT + '-reconciliation/0.1', reviewers: reviewers, summary: summary, papers: out };
}

function reconciliationText(payloads) { return JSON.stringify(reconcileReviewers(payloads), null, 2); }

// Analysis export (FR-14): bibliographic columns, one column per category, the decision and
// the AN_ columns of the loaded vocabulary. Multi-select values are semicolon-separated; the
// nicht-entscheidbar toggles fold into AN_Notes as machine-countable lines. Only
// Include papers carry analysis codes (coding rule 1). This is a separate export
// from the decision-log CSV, which is unchanged. A host can name columns and order them.
const BIB_COLS = ['ID', 'Zotero_Key', 'Author_Year', 'Title', 'DOI', 'Item_Type',
    'Publication_Year', 'Language', 'Source_Tool', 'Abstract', 'URL'];
function anExportOrder() { return HOST.analysisOrder ? HOST.analysisOrder(anFieldNames()) : anFieldNames(); }

function analysisCsvHeader() { return BIB_COLS.concat(ALL_CATS.map(function(c) { return (HOST.columns || {})[c] || c; }),
    ['Studientyp', 'Decision', 'Exclusion_Reason', 'Notes'], anExportOrder()).join(','); }

// map a category slug to its Ja/Nein export cell from a three-level record
function catCell(cats, c) { return catLevel((cats || {})[c]) === 2 ? 'Ja' : 'Nein'; }

function analysisCsv(reviewerKey) {
    const rows = [analysisCsvHeader()];
    const dec = state.reviewers[reviewerKey] || {};
    let idn = 0;
    papers.forEach(function(p) {
        const rec = dec[p.id];
        if (!rec || rec.decision !== 'Include' || !recordRequirements(rec).ok) return;
        idn++;
        const a = readAnalysis(rec), f = a.fields;
        const anVal = function(name) {
            if (name === 'AN_Notes') return analysisNotes(a);
            const fld = anField(name), v = f[name];
            if (fld && fld.multi) return (Array.isArray(v) ? v : []).slice().sort().join(';');
            return v || '';
        };
        const cells = [
            idn, p.zotero_key || p.id, p.author_year || '', p.title || '', p.doi || '',
            p.item_type || '', p.publication_year || '', p.language || '', p.source_tool || '',
            p.abstract || '', p.url || '',
            ...ALL_CATS.map(function(c) { return catCell(rec.categories, c); }),
            (f.Studientyp || ''), rec.decision, '', ''
        ];
        anExportOrder().forEach(function(name) { cells.push(anVal(name)); });
        rows.push(cells.map(csvCell).join(','));
    });
    return rows.join('\n');
}

// Utilities

function download(filename, content, mime) {
    const blob = new Blob([content], { type: mime || 'text/plain' });
    const url = URL.createObjectURL(blob);
    let a = document.createElement('a');
    a.href = url; a.download = filename; document.body.appendChild(a); a.click();
    document.body.removeChild(a); URL.revokeObjectURL(url);
}

// Test hook (P1). One definition exposed under two names, no line above is
// changed and no runtime behaviour changes:
//   window.EC._test        headless harness. run-tests.html loads prisma-data.js
//                          first, so window.EC exists here; tests.js reads this.
//   window.__PRISMA_TEST__  survives on the production page prisma.html, where
//                          prisma.js loads before prisma-data.js and the data
//                          layer then replaces window.EC (dropping EC._test).
//                          Browser-agent traces use this name.
// Both point at the same object, so a trace on the real page can also drive the
// surfaces (showSurface) and the M3 reading layers (setReadMode, splitDocLayers).
// state and work are getters, never stale direct references (work is reassigned
// by resetWork, so a captured reference would go dead after a paper change).
const TEST_HOOK = {
    // constants
    CAT_GROUPS: CAT_GROUPS, ALL_CATS: ALL_CATS,
    EXCLUSION_REASONS: EXCLUSION_REASONS, SEED: SEED, REVIEWER_SCHEMA: REVIEWER_SCHEMA,
    // decision logic
    deriveDecision: deriveDecision, finalDecisionOf: finalDecisionOf, divergent: divergent,
    abstractQuality: abstractQuality, evidenceCount: evidenceCount, evidenceRowsHtml: evidenceRowsHtml,
    aiProposal: aiProposal, humanDecision: humanDecision, expertAssessment: expertAssessment,
    // aggregation
    computeFlow: computeFlow,
    // parsing and rendering helpers
    countOcc: countOcc, stripFrontmatter: stripFrontmatter, inlineMd: inlineMd,
    renderMarkdown: renderMarkdown, splitDocLayers: splitDocLayers, paperBodyMarkdown: paperBodyMarkdown,
    publisherCoverEnd: publisherCoverEnd, decodeConverterEntities: decodeConverterEntities,
    readingShellHtml: readingShellHtml, normalizedDoi: normalizedDoi, doiHref: doiHref,
    normalizedSourceUrl: normalizedSourceUrl, urlOnlyLine: urlOnlyLine, sameSourceUrl: sameSourceUrl, authorDisplay: authorDisplay,
    sourcePillHtml: sourcePillHtml, paperIdentityReady: paperIdentityReady,
    // generated report text and persistence payload
    disclosureMarkdown: disclosureMarkdown, reviewerPayload: reviewerPayload,
    reviewerFileText: reviewerFileText, sortedDecisions: sortedDecisions,
    isReviewerId: isReviewerId, normalizedReviewerKey: normalizedReviewerKey, reviewerPath: reviewerPath,
    selectReviewer: selectReviewer, importReviewerPayload: importReviewerPayload,
    canEdit: canEdit, setEditMode: setEditMode,
    // A governed transfer of an agent packet runs as an agent session (ADR-044 refuses agent keys to humans).
    // Only a test changes the actor of a running window. Each actor has a storage of its own.
    setRunActor: function(actor) {
        runActor = actor === 'agent' ? 'agent' : 'human';
        lastLocalText = localStorage.getItem(storageKey(LS_KEY));
        localConflicts = {};
    },
    reviewerEnvelope: function(key) { return reviewerEnvelopes[key] ? JSON.parse(JSON.stringify(reviewerEnvelopes[key])) : null; },
    setReviewerEnvelope: function(key, payload) { reviewerEnvelopes[key] = JSON.parse(JSON.stringify(payload)); },
    validateReviewerPayload: validateReviewerPayload, save: save, saveStatus: function() { return saveStatus; },
    loadAllReviewers: loadAllReviewers,
    reviewerFileErrors: function() { return JSON.parse(JSON.stringify(reviewerFileErrors)); },
    reviewerRecoveryPending: function() { return JSON.parse(JSON.stringify(reviewerRecoveryPending)); },
    mergeReviewerDecisions: mergeReviewerDecisions,
    // stateful seams for inline fixtures
    setPapers: function(p) { papers = p; }, renderData: renderData,
    getState: function() { return state; },
    getWork: function() { return work; },
    curDec: curDec, resetWork: resetWork, refreshAssess: refreshAssess,
    pinEvidence: pinEvidence, unpinEvidence: unpinEvidence, commit: commit, saveCurrent: saveCurrent,
    railHtml: railHtml, referenceProposalsHtml: referenceProposalsHtml, evidenceListHtml: evidenceListHtml, chipHtml: chipHtml, categoryChipHtml: categoryChipHtml,
    statusLabel: statusLabel, listState: listState, isCaptured: isCaptured, isDone: isDone, paperSubject: paperSubject,
    draftFor: draftFor, saveGate: saveGate, saveMode: saveMode, workDirty: function() { return !!work.dirty; },
    setWork: function(w) { work = w; }, markDirty: markDirty, drafts: function() { return JSON.parse(JSON.stringify(drafts)); },
    positionBarHtml: positionBarHtml, visibleRows: visibleRows, filtersHtml: filtersHtml, readFilterQuery: readFilterQuery,
    normalizeAssignment: normalizeAssignment, loadAssignment: loadAssignment, activeAssignee: activeAssignee,
    assigneeFilterAvailable: assigneeFilterAvailable,
    setAssignment: function(obj) { assignment = normalizeAssignment(obj); },
    setPeerTracks: function(obj) { peerTracks = obj || {}; }, peerKeysFor: peerKeysFor, isDisputed: isDisputed,
    nextKind: nextKind, gotoNext: gotoNext, termLabel: termLabel,
    syncUrl: syncUrl, gotoNextOpen: gotoNextOpen, renderScreening: renderScreening, workspaceBarHtml: workspaceBarHtml,
    modeSwitchAvailable: modeSwitchAvailable, localEditingAvailable: localEditingAvailable,
    setManifestReachable: function(value) { manifestReachable = !!value; },
    setFulltextManifest: function(value) { fulltextManifest = value; },
    setFsSupported: function(value) { fsOverride = value === undefined ? null : !!value; },
    serializeAll: serializeAll, loadLocal: loadLocal, attachHumanContract: attachHumanContract,
    resolveReviewerConflict: resolveReviewerConflict, reviewerConflicts: function() { return JSON.parse(JSON.stringify(reviewerConflicts)); },
    adoptVerifications: adoptVerifications, writeReviewerFile: writeReviewerFile, recordProblem: recordProblem,
    quarantinedRecords: function() { return JSON.parse(JSON.stringify(quarantinedRecords)); },
    bindFolder: bindFolder, reservedKey: reservedKey, replaceGlyphNames: replaceGlyphNames, snippetAround: snippetAround,
    normalizeSearchText: normalizeSearchText, setServedAgentEnvelope: function(obj) { servedAgentEnvelope = obj; adoptAgentTrack(); },
    sourceMarkHtml: sourceMarkHtml, versionMetaHtml: versionMetaHtml, EXPERT_EXCLUSION_REASON: EXPERT_EXCLUSION_REASON,
    corpusListHtml: corpusListHtml, corpusSearchResults: corpusSearchResults,
    setCorpusQuery: function(x) { corpusQuery = String(x || ''); },
    setCorpusIndex: function(x) { corpusIndex = x; }, isScreenable: isScreenable, firstEntryIndex: firstEntryIndex,
    startIndexForPaper: startIndexForPaper,
    evidenceLayer: evidenceLayer, isPaperEvidence: isPaperEvidence,
    paperEvidenceMissing: paperEvidenceMissing, pinsRequiredForRecord: pinsRequiredForRecord,
    recordRequirements: recordRequirements, workingDecisionRecord: workingDecisionRecord,
    readSearchTerms: readSearchTerms,
    rememberSearchTerm: rememberSearchTerm, removeSearchTerm: removeSearchTerm,
    inTextQuickHtml: inTextQuickHtml, dockHintText: dockHintText,
    // PRISM lifecycle verification (kept separate from ordinary screening commits)
    LIFECYCLE_STATES: LIFECYCLE_STATES, verificationView: verificationView, legacyBaseline: legacyBaseline,
    ensureVerificationContract: ensureVerificationContract, advanceVerification: advanceVerification,
    provenanceHtml: provenanceHtml, historyHtml: historyHtml, actorIds: actorIds,
    annotationBody: annotationBody, annotationDiff: annotationDiff,
    correctedAnnotationBody: correctedAnnotationBody, VERIFICATION_RESULTS: VERIFICATION_RESULTS,
    // verification subject, expert-file record and its load-time projection (ADR-040)
    VERIFICATION_SCHEMA: VERIFICATION_SCHEMA, isAgentTrackPayload: isAgentTrackPayload,
    awaitsVerification: awaitsVerification, subjectRecordHash: subjectRecordHash,
    verificationEntry: verificationEntry, projectVerification: projectVerification,
    agentTrack: function() { return JSON.parse(JSON.stringify(agentTrack)); },
    setAgentTrack: function(reviewer, records) { agentTrack = { reviewer: reviewer, records: JSON.parse(JSON.stringify(records || {})) }; },
    verifications: function(key) { return JSON.parse(JSON.stringify(verificationRecords[key] || [])); },
    setVerifications: function(key, entries) { verificationRecords[key] = JSON.parse(JSON.stringify(entries || [])); },
    provenanceRefLabel: provenanceRefLabel, promptLabel: promptLabel, modelLabel: modelLabel,
    verificationRefList: verificationRefList,
    // analysis coding panel (FR-14, ADR-026)
    setAnalysisFields: function(d) { applyAnalysisVocab(d); },
    anVersion: function() { return anVocabVersion; },
    anFieldNames: anFieldNames, anField: anField, anVocab: anVocab,
    anStudyTypes: function() { return anStudyTypes; }, anExportOrder: anExportOrder,
    readAnalysis: readAnalysis, sanitizeAnalysis: sanitizeAnalysis, setAnalysis: setAnalysis,
    expectedCodingBasis: expectedCodingBasis, analysisRequirements: analysisRequirements,
    analysisNotes: analysisNotes, fulltextHint: fulltextHint, analysisPanelHtml: analysisPanelHtml,
    analysisCsvHeader: analysisCsvHeader, analysisCsv: analysisCsv,
    // surface + reading-layer drivers (browser-agent traces on the real page)
    showSurface: function(s) { showSurface(s); },
    setReadMode: function(m) { setReadMode(m); },
    activeLayerHtml: activeLayerHtml,
    // text-source provenance, load-token guard, decision log, reconciliation (ADR-027, pilot)
    loadReadingInto: loadReadingInto, applyReading: applyReading,
    readToken: function() { return readToken; }, textSource: function() { return currentTextSource; },
    setTextSource: function(source) { currentTextSource = source; },
    readingPending: function() { return readingPending; },
    textSourceCounts: textSourceCounts, decisionLogCsv: decisionLogCsv,
    reconcileReviewers: reconcileReviewers, reconciliationText: reconciliationText,
    // repo-root connect (ported from the paper lane's ADR-024 by operator decision)
    resolveScopes: resolveScopes, connectScope: function() { return connectScope; },
    screeningHandle: function() { return screeningHandle; },
    setScreeningHandle: function(handle) { screeningHandle = handle; }
};
window.EC = window.EC || {};
window.EC._test = TEST_HOOK;
window.__PRISMA_TEST__ = TEST_HOOK;

})();
