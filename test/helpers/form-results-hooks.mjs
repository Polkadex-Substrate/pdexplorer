// The loader of test/form-results.test.js: the real view modules, with the readers of the chain, the review and the submission
// answered by the test (globalThis.__forms). Everything else in those modules stays real.
import { STUBS, stubSource } from './form-results-stubs.mjs';
const name = (url) => String(url).split('/').pop();
export async function resolve(specifier, context, next) {
    const found = await next(specifier, context);
    if (!/-view\.js$/.test(context.parentURL || '') || !STUBS[name(found.url)]) return found;
    return { ...found, url: found.url + '?stub', shortCircuit: true };
}
export async function load(url, context, next) {
    if (!url.endsWith('?stub')) return next(url, context);
    const real = url.slice(0, -5);
    return { format: 'module', shortCircuit: true, source: stubSource(real, STUBS[name(real)]) };
}
