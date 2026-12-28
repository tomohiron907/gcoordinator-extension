// The preview webview in VS Code: the viewer (./preview.ts), with the paths the
// person selects sent to the extension host, which keeps them for
// `python -m gcoordinator selection` (GET /selection on the preview port).
import { enableSelection } from './preview';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };

const vscode = acquireVsCodeApi();

enableSelection((paths, version) => {
    vscode.postMessage({ type: 'selection', version, paths });
});
