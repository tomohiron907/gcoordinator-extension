// The preview in a plain browser tab, for `gc.preview()` without VS Code.
//
// The Python library (gcoordinator/_viewer.py) serves this page, the bundle and
// the preview data from 127.0.0.1. The viewer itself is the VS Code webview's
// (../webview/preview.ts): it takes its data as window messages, so this file
// only fetches the data and posts it to the page, as the extension host does.
//
// The paths the person selects (clicks) go back to the server, for
// `python -m gcoordinator selection`, with the version of the data they were
// selected in: a selection in older data is refused.
import { enableSelection } from '../webview/preview';

const status = document.getElementById('status') as HTMLElement;
let version = -1;           // of the data shown

function showStatus(text: string): void {
    status.textContent = text;
    status.classList.toggle('visible', text !== '');
}

async function load(newVersion: number): Promise<void> {
    const res = await fetch('/data', { cache: 'no-store' });
    const data = await res.json();
    document.title = data.title ? `${data.title} - gcoordinator` : 'gcoordinator preview';
    if (!data.path_lengths || data.path_lengths.length === 0) {
        showStatus('Waiting for gc.preview(paths) ...');
        return;
    }
    showStatus('');
    version = newVersion;
    window.postMessage({ type: 'update', ...data }, '*');
    // the selection already made in this data (a reloaded tab, another tab)
    const sel = await (await fetch('/selection', { cache: 'no-store' })).json();
    if (sel.version === version && sel.paths.length > 0) {
        window.postMessage({ type: 'select', paths: sel.paths }, '*');
    }
}

enableSelection((paths) => {
    fetch('/selection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version, paths }),
    }).catch(() => showStatus('Could not send the selection to the viewer.'));
});

// The server sends an event when gc.preview() sends new data (and pings, which
// also tell it this tab is still open). EventSource reconnects by itself, so
// the tab follows a restarted server.
const events = new EventSource('/events');
events.onmessage = (e: MessageEvent) => {
    load(parseInt(e.data, 10)).catch(() => showStatus('Could not load the preview data.'));
};
events.onerror = () => showStatus('The viewer stopped. Run gc.preview() again to restart it.');
