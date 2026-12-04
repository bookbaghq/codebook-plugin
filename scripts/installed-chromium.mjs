import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

function executable(file) {
    try {
        accessSync(file, constants.X_OK);
        return statSync(file).isFile();
    } catch {
        return false;
    }
}

export function findPlaywrightChromium(cache, platform, arch) {
    let entries;
    try {
        entries = readdirSync(cache);
    } catch {
        return;
    }
    let shells;
    if (platform === 'linux') {
        const directory = arch === 'arm64' ? 'chrome-headless-shell-linux-arm64' : 'chrome-headless-shell-linux64';
        shells = [directory + '/chrome-headless-shell', 'chrome-linux/headless_shell'];
    } else if (platform === 'darwin') {
        shells = ['chrome-headless-shell-mac-' + arch + '/chrome-headless-shell'];
    } else return;
    const revisions = entries.filter((name) => /^chromium_headless_shell-\d+$/.test(name))
        .sort((a, b) => Number(b.split('-').pop()) - Number(a.split('-').pop()));
    for (const revision of revisions) {
        const binary = shells.map((name) => path.join(cache, revision, name)).find(executable);
        if (binary) return binary;
    }
}

export function installedChromium() {
    const platform = process.platform;
    const caches = [];
    if (platform === 'linux') caches.push('/opt/codebook-browser/browsers');
    caches.push(path.join(homedir(), platform === 'darwin' ? 'Library/Caches' : '.cache', 'ms-playwright'));
    for (const cache of caches) {
        const binary = findPlaywrightChromium(cache, platform, process.arch);
        if (binary) return binary;
    }
    return [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/usr/bin/google-chrome'
    ].find(executable);
}
