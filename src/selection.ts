import { PathData } from './server';

/**
 * The data shown in the preview panel and the paths the person selected in it,
 * for `python -m gcoordinator selection` (GET /selection). The version tells a
 * selection made in the data shown before from one made in the current data.
 */
export class SelectionStore {
    private data: PathData | null = null;
    private version = 0;
    private paths: number[] = [];
    private time = 0;               // when the data or the selection last changed (s since 1970)

    /** New data is shown: its version, which the webview sends back with a selection. */
    setData(data: PathData): number {
        this.data = data;
        this.version++;
        this.paths = [];
        this.time = Date.now() / 1000;
        return this.version;
    }

    /** The webview's selection; false when it was made in older data. */
    select(version: number, paths: unknown): boolean {
        if (version !== this.version || !Array.isArray(paths)) { return false; }
        const n = this.data?.path_lengths.length ?? 0;
        this.paths = [...new Set(paths.filter(
            (i): i is number => Number.isInteger(i) && i >= 0 && i < n))].sort((a, b) => a - b);
        this.time = Date.now() / 1000;
        return true;
    }

    /** The panel was closed: nothing is shown any more. */
    clear(): void {
        this.data = null;
        this.paths = [];
        this.time = Date.now() / 1000;
    }

    toJSON(): object {
        return {
            app: 'gcoordinator-vscode',
            version: this.version,
            time: this.time,
            paths: this.paths,
            title: '',
            path_lengths: this.data?.path_lengths ?? [],
            coords_b64: this.data ? Buffer.from(this.data.coords).toString('base64') : '',
            speed_b64: this.data?.speed ? Buffer.from(this.data.speed).toString('base64') : '',
            extrusion_b64: this.data?.extrusion ? Buffer.from(this.data.extrusion).toString('base64') : '',
        };
    }
}
