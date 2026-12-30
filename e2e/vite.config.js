import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
export default defineConfig({
    // The sandbox worker must start without a dynamic script or network fetch.
    worker: { rollupOptions: { output: { inlineDynamicImports: true } } },
    root: fileURLToPath(new URL('../', import.meta.url)),
    publicDir: false,
    plugins: [{
        name: 'identity-dialog-fixture',
        async transformIndexHtml(html) {
            const win = new Window({ settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
            try {
                const doc = new win.DOMParser().parseFromString(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), 'text/html');
                const modal = doc.getElementById('identity-modal').outerHTML;
                const restake = doc.getElementById('restake-modal')?.outerHTML || '';
                const stakeCard = doc.getElementById('stake-modal')?.outerHTML || '';
                return html.replace('</body>', () => '<template id="identity-fixture">' + modal + '</template><template id="restake-fixture">' + restake + '</template><template id="stake-card-fixture">' + stakeCard + '</template>' + ['send', 'unstake'].map((id) => '<template id="' + id + '-fixture">' + doc.getElementById(id + '-modal').outerHTML + '</template>').join('') + '</body>');
            } finally { await win.happyDOM.close(); }
        }
    }],
    build: {
        target: 'esnext', outDir: 'outputs/parity-fixture', emptyOutDir: true,
        rollupOptions: { input: fileURLToPath(new URL('./fixture.html', import.meta.url)) }
    }
});
