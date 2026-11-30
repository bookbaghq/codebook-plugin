import assert from 'node:assert/strict';
import { chromiumLaunchArgs } from './story-browser.mjs';

const profile = '/temporary fixture/profile';
for (const platform of ['darwin', 'linux', 'win32']) {
    const args = chromiumLaunchArgs(profile, 4321, platform);
    assert.equal(args.includes('--use-mock-keychain'), platform === 'darwin', platform + ' keychain selection');
    assert.ok(args.includes('--user-data-dir=' + profile), platform + ' uses the disposable profile');
    assert.ok(args.includes('--proxy-bypass-list=<-loopback>;127.0.0.1:4321'), platform + ' keeps the loopback scope');
}
