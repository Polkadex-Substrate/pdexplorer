// Split out only the dedicated RPC worker. Every other policy, including any
// unexpected new location, stays subject to the original wallet assertions.
export function pageConfig(nginx){
    return nginx.replace(/^    location ~ \^\/assets\/rpc-direct-worker-[^{]+\{[^}]+\}/gm,'');
}
