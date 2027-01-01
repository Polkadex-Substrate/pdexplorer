// Declarations only: what the account page says. The tests come first (test/account-page-model.test.js).
const noBalance = () => ({ known: false, tiles: [], note: null, empty: null, free: null });
export const accountSeo = () => ({});
export const balanceFollower = () => noBalance;
export const accountModel = () => ({ title: '', address: '', name: {}, chips: [], links: [], own: false, corrected: null, balance: noBalance(), more: [], activity: { reading: false, transfers: {}, events: {} }, seo: {} });
