import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findPlaywrightChromium } from './installed-chromium.mjs';
import { chromiumLaunchArgs } from './story-browser.mjs';

const profile = '/temporary fixture/profile';
for (const platform of ['darwin', 'linux', 'win32']) {
    const args = chromiumLaunchArgs(profile, 4321, platform);
    assert.equal(args.includes('--use-mock-keychain'), platform === 'darwin', platform + ' keychain selection');
    assert.ok(args.includes('--user-data-dir=' + profile), platform + ' uses the disposable profile');
    assert.ok(args.includes('--proxy-bypass-list=<-loopback>;127.0.0.1:4321'), platform + ' keeps the loopback scope');
}

const cache = mkdtempSync(path.join(tmpdir(), 'codebook-chromium-discovery-'));
try {
    const shell = (revision, directory, mode) => {
        const file = path.join(cache, 'chromium_headless_shell-' + revision, directory, 'chrome-headless-shell');
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, '');
        chmodSync(file, mode);
        return file;
    };
    shell(900, 'chrome-headless-shell-linux-arm64', 0o755);
    const selected = shell(1254, 'chrome-headless-shell-linux-arm64', 0o755);
    shell(1255, 'chrome-headless-shell-linux64', 0o755);
    shell(1256, 'chrome-headless-shell-linux-arm64', 0o644);
    assert.equal(findPlaywrightChromium(cache, 'linux', 'arm64'), selected);
    assert.equal(findPlaywrightChromium(cache, 'darwin', 'arm64'), undefined);
} finally {
    rmSync(cache, { recursive: true, force: true });
}
