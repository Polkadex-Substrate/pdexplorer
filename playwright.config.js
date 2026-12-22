import { defineConfig } from '@playwright/test';
export default defineConfig({
    testDir: './e2e', outputDir: 'test/browser-artifacts/results', testMatch: '**/*.spec.js',
    forbidOnly: !!process.env.CI, retries: 0, workers: 1,
    timeout: 45000,
    reporter: [['list'], ['html', { open: 'never', outputFolder: 'test/browser-artifacts/report' }]],
    use: { baseURL: 'http://127.0.0.1:4179', trace: 'retain-on-failure', screenshot: 'only-on-failure', serviceWorkers: 'block' },
    projects: [
        { name: 'desktop-chromium', use: { browserName: 'chromium', viewport: { width: 1280, height: 900 } } },
        { name: 'desktop-firefox', use: { browserName: 'firefox', viewport: { width: 1280, height: 900 } } },
        { name: 'mobile-webkit-375', use: { browserName: 'webkit', viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } },
        { name: 'mobile-webkit-320', use: { browserName: 'webkit', viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true } }
    ],
    webServer: {
        command: 'npm run test:parity:build && npx vite preview --config e2e/vite.config.js --host 127.0.0.1 --port 4179 --strictPort',
        url: 'http://127.0.0.1:4179/e2e/fixture.html', reuseExistingServer: false, timeout: 120000
    }
});
