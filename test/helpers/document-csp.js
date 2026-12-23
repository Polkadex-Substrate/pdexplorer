// Split out only the dedicated workers. Every other policy, including any
// unexpected new location, stays subject to the original wallet assertions.
export function pageConfig(nginx){
    return nginx.replace(/^    location ~ \^\/assets\/(?:rpc-direct|playground)-worker-[^{]+\{[^}]+\}/gm,'');
}
