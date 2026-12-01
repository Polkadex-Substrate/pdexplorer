// Isolated wallet/view tests use synthetic calls without a runtime registry.
// Their explicit dependency stub keeps those tests scoped to wallet/refresh
// behavior. runtime-capabilities.test.js exercises real metadata and origin
// rules; capability-wiring.test.js checks the production submission integration.
export const capabilityTestContext = {
    capabilitySession: { error: () => null, routeError: () => null, signingCheck: () => () => true },
    assertCallableTransaction: async () => {}
};
