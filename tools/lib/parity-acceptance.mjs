import { readFileSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

// These three workflows predate PAR-04. They remain explicit release gaps until
// migrated to public browser acceptance; future deliveries cannot opt into this.
export const legacyFeatures = ['account:wallet-connection', 'account:native-transfer', 'account:multisig-execution'];
export const releaseChecks = ['tests', 'build', 'mutation', 'desktop-chromium', 'desktop-firefox', 'mobile-webkit',
    'keyboard', 'screen-reader', 'phone', 'nova'];
const origins = ['direct', 'proxy', 'multisig'];
const wallets = ['injected', 'walletconnect'];
const scenarios = ['account-change', 'runtime-change', 'rejection', 'failure', 'finality', 'approval-not-execution'];
const array = value => Array.isArray(value) ? value : [];
const equalSet = (a, b) => Array.isArray(a) && Array.isArray(b) && new Set(a).size === a.length &&
    a.length === b.length && a.every(value => b.includes(value));

// This validates the declared acceptance contract, not the truth of test results.
// CI executes the linked suites; release reports are reviewed evidence, not signatures.
export function validateAcceptance({ matrix, manifest, root, commit, evidence } = {}) {
    const errors = [], fail = message => errors.push(message);
    if (!matrix || !manifest || manifest.schemaVersion !== 1 || !Array.isArray(manifest.features) || !Array.isArray(manifest.workflows)) {
        return ['Invalid acceptance manifest schema (features and workflows must be arrays).'];
    }
    const rootPath = realpathSync(root instanceof URL ? fileURLToPath(root) : root);
    function file(path, label, pattern) {
        if (typeof path !== 'string' || !pattern.test(path) || isAbsolute(path) || path.split('/').includes('..')) {
            fail(`${label}: invalid path ${String(path)}`); return null;
        }
        try {
            const full = realpathSync(resolve(rootPath, path)), rel = relative(rootPath, full);
            if (rel.startsWith('..') || isAbsolute(rel) || !statSync(full).isFile()) throw new Error('not a repository file');
            return full;
        } catch { fail(`${label}: missing or unsafe file ${path}`); return null; }
    }
    function files(paths, label, pattern) {
        if (!Array.isArray(paths) || !paths.length) fail(`${label}: at least one test is required`);
        for (const path of array(paths)) file(path, label, pattern);
    }
    const baseline = manifest.baseline || {};
    for (const key of ['fixture', 'genesisHash', 'specVersion']) {
        if (baseline[key] !== matrix.baseline?.[key]) fail(`baseline ${key} differs from PAR-01`);
    }
    const fixturePath = file(baseline.fixture, 'baseline fixture', /^test\/fixtures\/.+\.json$/);
    if (fixturePath) {
        try {
            const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
            if (!/^0x(?:[a-f\d]{2})+$/i.test(fixture.metadata)) throw new Error('invalid metadata bytes');
            const hash = createHash('sha256').update(Buffer.from(fixture.metadata.slice(2), 'hex')).digest('hex');
            if (hash !== baseline.metadataSha256) fail('baseline metadata digest differs from fixture bytes');
            for (const key of ['genesisHash', 'specVersion']) if (fixture[key] !== baseline[key]) fail(`fixture ${key} differs from baseline`);
        } catch { fail('baseline fixture is not valid metadata JSON'); }
    }
    const rows = [...array(matrix.routes).map(row => ({ ...row, id: `route:${row.module}` })),
        ...array(matrix.accountFeatures).map(row => ({ ...row, id: `account:${row.id}` }))];
    const features = new Map(), workflows = new Map();
    for (const [items, map, label] of [[manifest.features, features, 'feature'], [manifest.workflows, workflows, 'workflow']]) {
        for (const item of items) {
            if (!item || typeof item.id !== 'string' || map.has(item.id)) { fail(`Invalid or duplicate ${label} id`); continue; }
            map.set(item.id, item);
        }
    }
    if (!equalSet([...features.keys()], rows.map(row => row.id))) fail('feature checklist must contain exactly every PAR-01 route/account feature');
    for (const row of rows) {
        const feature = features.get(row.id); if (!feature) continue;
        const label = `feature ${row.id}`;
        if (feature.status !== row.status) fail(`${label}: stale status`);
        if (!equalSet(feature.issues, row.issues)) fail(`${label}: stale issues`);
        if (!['pending', 'legacy', 'foundation', 'public'].includes(feature.coverage)) fail(`${label}: invalid coverage`);
        if (feature.coverage === 'legacy') {
            if (!legacyFeatures.includes(row.id)) fail(`${label}: not an existing legacy feature`);
            files(feature.tests, `${label} legacy tests`, /^test\/.+\.test\.js$/);
        }
        if (row.status === 'implemented' && feature.coverage !== 'public' && !(feature.coverage === 'legacy' && legacyFeatures.includes(row.id))) {
            fail(`${label}: implemented features require public workflow coverage`);
        }
        if (['foundation', 'public'].includes(feature.coverage) && !array(feature.workflows).length) fail(`${label}: missing workflow links`);
        for (const id of array(feature.workflows)) {
            const workflow = workflows.get(id);
            if (!workflow || !array(workflow.features).includes(row.id)) fail(`${label}: workflow ${id} needs a reciprocal link`);
            if (feature.coverage === 'public' && workflow?.delivery !== 'public') fail(`${label}: public coverage requires public workflows`);
        }
    }
    for (const workflow of workflows.values()) {
        const label = `workflow ${workflow.id}`;
        if (!['foundation', 'public'].includes(workflow.delivery)) fail(`${label}: invalid delivery scope`);
        if (workflow.fixture !== baseline.fixture) fail(`${label}: fixture must use the verified baseline`);
        file(workflow.fixture, `${label} fixture`, /^test\/fixtures\/.+\.json$/);
        files(workflow.tests, `${label} tests`, /^test\/.+\.test\.js$/);
        files(workflow.browserTests, `${label} browser tests`, /^e2e\/.+\.spec\.js$/);
        if (!array(workflow.features).length) fail(`${label}: missing feature links`);
        for (const id of array(workflow.features)) {
            if (!array(features.get(id)?.workflows).includes(workflow.id)) fail(`${label}: feature ${id} needs a reciprocal link`);
        }
        if (typeof workflow.signing !== 'boolean') fail(`${label}: signing must be explicit`);
        if (workflow.signing) {
            for (const [key, required] of Object.entries({ origins, wallets, scenarios })) {
                if (!required.every(value => array(workflow[key]).includes(value))) fail(`${label}: incomplete ${key}`);
            }
        }
    }
    if (evidence !== undefined) {
        if (!evidence || !/^[a-f\d]{40}$/i.test(commit || '') || evidence.commit !== commit) fail('release evidence commit does not match checkout');
        for (const check of releaseChecks) {
            const result = evidence?.checks?.[check];
            if (result?.status !== 'passed' || typeof result.evidence !== 'string' || !result.evidence.trim()) fail(`release check ${check}: passed result and evidence required`);
        }
        if (!equalSet(evidence?.workflows, [...workflows.keys()])) fail('release evidence must list every workflow');
        const unresolved = rows.filter(row => row.status !== 'implemented' || features.get(row.id)?.coverage !== 'public').map(row => row.id);
        if (!equalSet(evidence?.unresolved, unresolved)) fail('release evidence must retain all unresolved feature scope, including legacy coverage');
    }
    return errors;
}
