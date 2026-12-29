// What the UX check (ux-check.mjs) reads in this repository.
export default {
    // What a person sees. The runtime data under lib/data holds none of it.
    files: /^(?:index\.html|script\.js|[\w-]+\.css|lib\/.+\.js)$/,
    skip: /\.(?:test|spec)\.|^lib\/data\//,
    // Where a colour may be written: styles.css as a custom property only, and the brand page, which shows them.
    tokens: ['styles.css', 'lib/brand-page.js'],
    // "none": this product uses none. "token": only as a custom property in a token file.
    gradients: 'token',
    // What 1rem is, in px.
    rootPx: 16,
    // What a branch is compared with outside a pull request.
    bases: ['upstream/main', 'origin/main', 'main'],
    // Until this day the check only reports.
    blockFrom: '2027-01-02',
};
