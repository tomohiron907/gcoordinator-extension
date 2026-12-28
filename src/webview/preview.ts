import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { initSpaceMouse, applySpaceMouseToCamera, setupSpaceMouseScene } from './spacemouse';

// ---- Scene setup ----

const container = document.getElementById('canvas-container') as HTMLElement;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(container.clientWidth, container.clientHeight);
renderer.setClearColor(0x1e1e1e);
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = null;

const camera = new THREE.PerspectiveCamera(
    60,
    container.clientWidth / container.clientHeight,
    0.1,
    10000
);
camera.position.set(50, -180, 120);
camera.up.set(0, 0, 1);
camera.lookAt(0, 0, 0);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.target.set(0, 0, 0);

// ---- Render on demand ----
let needsRender = true;
function scheduleRender(): void { needsRender = true; }

// Fires on every camera change (including during damping), so damping frames are covered.
controls.addEventListener('change', scheduleRender);

initSpaceMouse();
setupSpaceMouseScene(scene, () => pathMeshes.filter(m => m.visible));

// Grid in XY plane (Z=0 is the printer bed)
const grid = new THREE.GridHelper(200, 20, 0x555555, 0x333333);
grid.rotation.x = Math.PI / 2;
scene.add(grid);

const axes = new THREE.AxesHelper(50);
scene.add(axes);

// Lighting for shading
const ambientLight = new THREE.AmbientLight(0xffffff, 0.15);
scene.add(ambientLight);

const dirLight1 = new THREE.DirectionalLight(0xffffff, 1.2);
dirLight1.position.set(1, -1, 2);
scene.add(dirLight1);

const dirLight2 = new THREE.DirectionalLight(0xffffff, 0.5);
dirLight2.position.set(-1, 1, -1);
scene.add(dirLight2);

// ---- Nozzle cone ----

const NOZZLE_HEIGHT = 10;
const nozzleGeo = new THREE.ConeGeometry(4, NOZZLE_HEIGHT, 16);
const nozzleMat = new THREE.MeshPhongMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
    side: THREE.DoubleSide,
});
const nozzleMesh = new THREE.Mesh(nozzleGeo, nozzleMat);
nozzleMesh.rotation.x = -Math.PI / 2; // tip points down (-Z)
nozzleMesh.visible = false;
scene.add(nozzleMesh);

// ---- State ----

let pathMeshes: THREE.Mesh[] = [];
let travelLines: Line2[] = [];
let travelLineMaterials: LineMaterial[] = [];
let storedPathLengths: number[] = [];
let storedLayerCoords: Float32Array[] = [];
let storedTravelCoords: Float32Array[] = [];
let storedTravelPathLengths: number[] = [];
let currentTopIndex = -1;
let basePathColor = '#ffffff';
// each path's speed (mm/s) and extrusion (mm of filament per mm of path) per point, when
// the data has them (a GCode was shown)
let storedSpeed: Float32Array[] = [];
let storedExtrusion: Float32Array[] = [];

// ---- Vertical slider (layer range) ----

const vSlider    = document.getElementById('layer-slider') as HTMLInputElement;
const vValLabel  = document.getElementById('layer-val')   as HTMLElement;
const totalLabel = document.getElementById('layer-total') as HTMLElement;

function applyVerticalSlider(): void {
    const total = pathMeshes.length;
    if (total === 0) { return; }

    const maxVisible = parseInt(vSlider.value, 10);

    // Restore previous top layer to full draw range before switching
    if (currentTopIndex >= 0 && currentTopIndex < pathMeshes.length) {
        const prevN = storedPathLengths[currentTopIndex];
        pathMeshes[currentTopIndex].geometry.setDrawRange(0, (prevN - 1) * 24);
    }

    // Restore any dimming from curve slider
    dimLowerLayers(false);

    // Update layer visibility
    vValLabel.textContent = String(maxVisible + 1);
    pathMeshes.forEach((mesh, i) => {
        mesh.visible = i <= maxVisible;
    });
    travelLines.forEach((line, i) => {
        const vis = (i + 1) <= maxVisible;
        line.visible = vis;
        if (vis) {
            (line.geometry as LineGeometry).instanceCount = Infinity; // fully drawn for past travels
        } else {
            (line.geometry as LineGeometry).instanceCount = 0; // reset any partial draw
        }
    });

    currentTopIndex = maxVisible;

    // Sync horizontal slider to the new top layer (including travel extension if present)
    const topLen = storedPathLengths[maxVisible];
    const travelExtra = (storedTravelPathLengths[maxVisible] ?? 0) > 0
        ? (storedTravelPathLengths[maxVisible] + 1) : 0;
    const totalLen = topLen + travelExtra;
    hSlider.min   = '1';
    hSlider.max   = String(totalLen);
    hSlider.value = String(totalLen);
    hTotalLabel.textContent = String(totalLen);
    applyHorizontalSlider(); // sets hValLabel and nozzle based on current slider value
    scheduleRender();
}

vSlider.addEventListener('input', applyVerticalSlider);

// ---- Horizontal slider (curve range of the top layer) ----

const hSlider      = document.getElementById('curve-slider') as HTMLInputElement;
const hValLabel    = document.getElementById('curve-val')   as HTMLElement;
const hTotalLabel  = document.getElementById('curve-total') as HTMLElement;

let lowerLayersDimmed = false;

function dimLowerLayers(dim: boolean): void {
    lowerLayersDimmed = dim;
    applyPathColors();
}

// Each path's color: selected, dimmed (below the top path while the curve slider is moved
// back) or the path color.
function applyPathColors(): void {
    const byValue = colorMode !== 'none' && valuesOf(colorMode).length > 0;
    pathMeshes.forEach((mesh, i) => {
        const material = mesh.material as THREE.MeshPhongMaterial;
        const vertexColors = byValue && !selected.has(i);
        if (material.vertexColors !== vertexColors) {
            material.vertexColors = vertexColors;
            material.needsUpdate = true;
        }
        // with vertex colors, the material color multiplies them: white, or grey to dim
        // selected: orange on white, magenta (not on the color ramp) when colored by value
        if (selected.has(i)) { material.color.setHex(byValue ? SELECTED_COLOR_ON_RAMP : SELECTED_COLOR); }
        else if (lowerLayersDimmed && i < currentTopIndex) { material.color.setHex(0x555555); }
        else if (byValue) { material.color.setHex(0xffffff); }
        else { material.color.set(basePathColor); }
    });
}

function applyHorizontalSlider(): void {
    if (currentTopIndex < 0 || pathMeshes.length === 0) { return; }
    const pointCount = parseInt(hSlider.value, 10);
    const mainLen    = storedPathLengths[currentTopIndex];
    const maxPoints  = parseInt(hSlider.max, 10);

    if (pointCount <= mainLen) {
        // ---- Main path phase ----
        const indexCount = Math.max(0, pointCount - 1) * 24;
        pathMeshes[currentTopIndex].geometry.setDrawRange(0, indexCount);
        // Hide travel line for this path while still printing
        const tl = travelLines[currentTopIndex];
        if (tl) { tl.visible = false; (tl.geometry as LineGeometry).instanceCount = 0; }
        hValLabel.textContent = String(pointCount);
        dimLowerLayers(pointCount < maxPoints);
        updateNozzle(currentTopIndex, pointCount - 1);
    } else {
        // ---- Travel phase ----
        // Show main path in full
        pathMeshes[currentTopIndex].geometry.setDrawRange(0, (mainLen - 1) * 24);
        // travelStep: 1-based index into travel pts array (pts[0] = end of main path)
        const travelStep = pointCount - mainLen;
        const tl   = travelLines[currentTopIndex];
        const tPts = storedTravelCoords[currentTopIndex];
        if (tl && tPts) {
            tl.visible = true;
            (tl.geometry as LineGeometry).instanceCount = travelStep; // show pts[0..travelStep] = travelStep segments
            nozzleMesh.position.set(
                tPts[travelStep * 3],
                tPts[travelStep * 3 + 1],
                tPts[travelStep * 3 + 2] + NOZZLE_HEIGHT / 2
            );
            nozzleMesh.visible = true;
        }
        hValLabel.textContent = String(pointCount);
        dimLowerLayers(true);
    }
    scheduleRender();
}

hSlider.addEventListener('input', applyHorizontalSlider);

// ---- Nozzle update ----

function updateNozzle(layerIndex: number, pointIndex: number): void {
    const coords = storedLayerCoords[layerIndex];
    if (!coords) { nozzleMesh.visible = false; return; }

    nozzleMesh.position.set(
        coords[pointIndex * 3],
        coords[pointIndex * 3 + 1],
        coords[pointIndex * 3 + 2] + NOZZLE_HEIGHT / 2
    );
    nozzleMesh.visible = true;
}

// ---- Helpers ----

function b64ToFloat32Array(b64: string): Float32Array {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new Float32Array(bytes.buffer);
}

// ---- Diamond tube geometry builder ----

const _Z_AXIS = new THREE.Vector3(0, 0, 1);
const _X_AXIS = new THREE.Vector3(1, 0, 0);

function buildDiamondTube(positions: Float32Array, N: number, nozzleSize: number): THREE.BufferGeometry {
    const halfWidth  = nozzleSize / 2;
    const halfHeight = nozzleSize / 4;

    const posOut   = new Float32Array(12 * N);
    const indexOut = new Uint32Array((N - 1) * 24);

    // Reuse Vector3 instances to avoid GC pressure in the hot loop
    const d     = new THREE.Vector3();
    const right = new THREE.Vector3();
    const up    = new THREE.Vector3();
    const tmp   = new THREE.Vector3();

    for (let i = 0; i < N; i++) {
        const prev = i > 0     ? i - 1 : 0;
        const next = i < N - 1 ? i + 1 : N - 1;

        d.set(
            positions[next * 3]     - positions[prev * 3],
            positions[next * 3 + 1] - positions[prev * 3 + 1],
            positions[next * 3 + 2] - positions[prev * 3 + 2]
        );
        if (d.lengthSq() < 1e-20) { d.set(1, 0, 0); }
        d.normalize();

        right.crossVectors(_Z_AXIS, d);
        if (right.lengthSq() < 1e-10) { right.crossVectors(_X_AXIS, d); }
        right.normalize();

        up.crossVectors(d, right).normalize();

        const px = positions[i * 3];
        const py = positions[i * 3 + 1];
        const pz = positions[i * 3 + 2];
        const base = i * 12;

        // right tip
        tmp.set(px, py, pz).addScaledVector(right, halfWidth);
        posOut[base]     = tmp.x; posOut[base + 1] = tmp.y; posOut[base + 2] = tmp.z;

        // top tip
        tmp.set(px, py, pz).addScaledVector(up, halfHeight);
        posOut[base + 3] = tmp.x; posOut[base + 4] = tmp.y; posOut[base + 5] = tmp.z;

        // left tip
        tmp.set(px, py, pz).addScaledVector(right, -halfWidth);
        posOut[base + 6] = tmp.x; posOut[base + 7] = tmp.y; posOut[base + 8] = tmp.z;

        // bottom tip
        tmp.set(px, py, pz).addScaledVector(up, -halfHeight);
        posOut[base + 9]  = tmp.x; posOut[base + 10] = tmp.y; posOut[base + 11] = tmp.z;
    }

    // Build index buffer: 4 quads per segment, 2 triangles per quad (CCW from outside)
    let idx = 0;
    for (let i = 0; i < N - 1; i++) {
        const b = i * 4;
        for (let c = 0; c < 4; c++) {
            const c1 = (c + 1) & 3; // modulo 4
            const bi = b + c;
            const ni = b + c1;
            const bj = b + 4 + c;
            const nj = b + 4 + c1;
            indexOut[idx++] = bi; indexOut[idx++] = ni; indexOut[idx++] = nj;
            indexOut[idx++] = bi; indexOut[idx++] = nj; indexOut[idx++] = bj;
        }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(posOut, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(12 * N).fill(1), 3));
    geo.setIndex(new THREE.BufferAttribute(indexOut, 1));
    return geo;
}

// ---- Message handler ----

interface UpdateMessage {
    type: 'update';
    path_lengths: number[];
    coords_b64: string;
    travel_path_lengths: number[];
    travel_coords_b64: string;
    nozzleSize?: number;
    speed_b64?: string;
    extrusion_b64?: string;
    pathColor?: string;
    travelColor?: string;
}

const computingOverlay = document.getElementById('computing-overlay');

window.addEventListener('message', (event: MessageEvent) => {
    const msg = event.data as UpdateMessage;

    if (msg.type === 'computing') {
        const computing = (event.data as { type: string; computing: boolean }).computing;
        computingOverlay?.classList.toggle('visible', computing);
        return;
    }

    if ((msg as { type: string }).type === 'select') {
        setSelection((event.data as { type: string; paths: number[] }).paths || []);
        return;
    }

    if (msg.type !== 'update') { return; }

    // Clear old meshes
    pathMeshes.forEach((mesh) => {
        scene.remove(mesh);
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
    });
    pathMeshes = [];
    travelLines.forEach((line) => {
        scene.remove(line);
        line.geometry.dispose();
        (line.material as THREE.Material).dispose();
    });
    travelLines = [];
    travelLineMaterials = [];
    storedLayerCoords = [];
    storedTravelCoords = [];

    const { path_lengths, coords_b64, travel_path_lengths, travel_coords_b64, nozzleSize = 0.4, pathColor = '#ffffff', travelColor = '#ffffff' } = msg;
    storedTravelPathLengths = travel_path_lengths || [];
    basePathColor = pathColor;
    dataVersion = (msg as { version?: number }).version ?? -1;
    selected.clear();
    storedPathLengths = path_lengths;
    const allCoords = b64ToFloat32Array(coords_b64);
    const allSpeed = msg.speed_b64 ? b64ToFloat32Array(msg.speed_b64) : null;
    const allExtrusion = msg.extrusion_b64 ? b64ToFloat32Array(msg.extrusion_b64) : null;
    storedSpeed = [];
    storedExtrusion = [];
    const travelCoords = travel_coords_b64 ? b64ToFloat32Array(travel_coords_b64) : new Float32Array(0);

    // Build one diamond-tube Mesh per path
    let offset = 0;
    for (let pi = 0; pi < path_lengths.length; pi++) {
        const len = path_lengths[pi];
        const positions = allCoords.slice(offset * 3, (offset + len) * 3);

        const geometry = buildDiamondTube(positions, len, nozzleSize);
        const material = new THREE.MeshPhongMaterial({ color: new THREE.Color(pathColor), side: THREE.FrontSide, flatShading: true, shininess: 60 });
        const mesh = new THREE.Mesh(geometry, material);
        scene.add(mesh);
        pathMeshes.push(mesh);
        storedLayerCoords.push(positions);
        if (allSpeed) { storedSpeed.push(allSpeed.slice(offset, offset + len)); }
        if (allExtrusion) { storedExtrusion.push(allExtrusion.slice(offset, offset + len)); }
        offset += len;
    }

    // Build travel lines between consecutive paths
    let travelOffset = 0;
    for (let pi = 0; pi < path_lengths.length - 1; pi++) {
        const endCoords   = storedLayerCoords[pi];
        const startCoords = storedLayerCoords[pi + 1];
        const endLen = path_lengths[pi];
        const wayCount = (travel_path_lengths && travel_path_lengths[pi]) ? travel_path_lengths[pi] : 0;

        const pts: number[] = [
            endCoords[(endLen - 1) * 3],
            endCoords[(endLen - 1) * 3 + 1],
            endCoords[(endLen - 1) * 3 + 2],
        ];
        for (let wi = 0; wi < wayCount; wi++) {
            pts.push(
                travelCoords[(travelOffset + wi) * 3],
                travelCoords[(travelOffset + wi) * 3 + 1],
                travelCoords[(travelOffset + wi) * 3 + 2],
            );
        }
        pts.push(startCoords[0], startCoords[1], startCoords[2]);

        const ptsArray = new Float32Array(pts);
        const geo = new LineGeometry();
        geo.setPositions(pts);
        const mat = new LineMaterial({
            color: new THREE.Color(travelColor).getHex(),
            linewidth: 2,
            opacity: 0.1,
            transparent: true,
            resolution: new THREE.Vector2(container.clientWidth, container.clientHeight),
        });
        const line = new Line2(geo, mat);
        scene.add(line);
        travelLines.push(line);
        travelLineMaterials.push(mat);
        storedTravelCoords.push(ptsArray);
        travelOffset += wayCount;
    }

    // Reset vertical slider
    const total = path_lengths.length;
    vSlider.min   = '0';
    vSlider.max   = String(total - 1);
    vSlider.value = String(total - 1); // top = show all
    totalLabel.textContent = String(total);
    vValLabel.textContent  = String(total);
    currentTopIndex = total - 1;

    // Reset horizontal slider for the top layer (including travel extension if present)
    const topLen = path_lengths[total - 1];
    const initTravelExtra = (storedTravelPathLengths[total - 1] ?? 0) > 0
        ? (storedTravelPathLengths[total - 1] + 1) : 0;
    hSlider.min   = '1';
    hSlider.max   = String(topLen + initTravelExtra);
    hSlider.value = String(topLen + initTravelExtra);
    hTotalLabel.textContent = String(topLen + initTravelExtra);

    // Apply layer visibility
    pathMeshes.forEach((mesh, i) => { mesh.visible = i <= currentTopIndex; });
    travelLines.forEach((line, i) => {
        const vis = (i + 1) <= currentTopIndex;
        line.visible = vis;
        if (vis) { line.geometry.setDrawRange(0, Infinity); }
        else      { line.geometry.setDrawRange(0, 0); }
    });
    applyHorizontalSlider(); // sets hValLabel and nozzle based on current slider value
    applyColorMode();
    showSelection();
    scheduleRender();
});

// ---- Coloring by speed or extrusion ----
//
// White by default; "Speed" or "Extrusion" colors each point by the print_speed (mm/s, the
// G-code's F / 60) or the filament per mm of path (the G-code's E over the segment's
// length) of the segment that starts there, from blue (lowest) to red (highest). Only when
// the data has these values, which come from a GCode.

type ColorMode = 'none' | 'speed' | 'extrusion';
const COLOR_MODES: { mode: ColorMode; label: string; unit: string }[] = [
    { mode: 'none', label: 'White', unit: '' },
    { mode: 'speed', label: 'Speed', unit: 'mm/s' },
    { mode: 'extrusion', label: 'Extrusion', unit: 'mm of filament / mm' },
];
const RAMP = ['#2f6fdb', '#25b5c9', '#7fd35a', '#f5d63d', '#f08a2c', '#d9342b'];   // low -> high
const COLOR_MODE_KEY = 'gcoordinator.colorMode';

let colorMode: ColorMode = (() => {
    try {
        const saved = window.localStorage?.getItem(COLOR_MODE_KEY);
        return COLOR_MODES.some(m => m.mode === saved) ? saved as ColorMode : 'none';
    } catch { return 'none'; }
})();

function valuesOf(mode: ColorMode): Float32Array[] {
    if (mode === 'speed') { return storedSpeed; }
    if (mode === 'extrusion') { return storedExtrusion; }
    return [];
}

const rampColors = RAMP.map(c => new THREE.Color(c));
function rampColor(t: number, out: THREE.Color): THREE.Color {
    const x = Math.min(1, Math.max(0, t)) * (rampColors.length - 1);
    const k = Math.min(rampColors.length - 2, Math.floor(x));
    return out.copy(rampColors[k]).lerp(rampColors[k + 1], x - k);
}

function formatValue(v: number): string {
    return Math.abs(v) >= 100 ? v.toFixed(0) : Number(v.toPrecision(3)).toString();
}

const colorPanel = document.createElement('div');
colorPanel.style.cssText = 'position:absolute; top:12px; right:12px; padding:6px 8px; '
    + 'border-radius:4px; background:rgba(0,0,0,0.6); color:#ddd; font-size:12px; '
    + 'display:flex; flex-direction:column; gap:6px; min-width:170px;';
const colorSelect = document.createElement('select');
colorSelect.style.cssText = 'background:#2a2a2a; color:#ddd; border:1px solid #555; '
    + 'border-radius:3px; font-size:12px; padding:2px 4px;';
for (const m of COLOR_MODES) {
    const option = document.createElement('option');
    option.value = m.mode;
    option.textContent = m.mode === 'none' ? 'Color: white' : `Color: ${m.label.toLowerCase()}`;
    colorSelect.appendChild(option);
}
const legend = document.createElement('div');
legend.style.cssText = 'display:none; flex-direction:column; gap:2px;';
const legendBar = document.createElement('div');
legendBar.style.cssText = `height:8px; border-radius:2px; background:linear-gradient(to right, ${RAMP.join(', ')});`;
const legendLabels = document.createElement('div');
legendLabels.style.cssText = 'display:flex; justify-content:space-between; gap:8px;';
const legendMin = document.createElement('span');
const legendMax = document.createElement('span');
legendLabels.append(legendMin, legendMax);
const legendUnit = document.createElement('div');
legendUnit.style.cssText = 'color:#999;';
legend.append(legendBar, legendLabels, legendUnit);
const colorHint = document.createElement('div');
colorHint.style.cssText = 'display:none; color:#999; max-width:220px;';
colorHint.textContent = 'Speed and extrusion are known for a GCode: gc.preview(gcode), '
    + 'or python -m gcoordinator view script.py.';
colorPanel.append(colorSelect, legend, colorHint);
container.appendChild(colorPanel);
// clicks and keys on the panel are not clicks on the paths
colorPanel.addEventListener('pointerdown', e => e.stopPropagation());
colorPanel.addEventListener('pointerup', e => e.stopPropagation());
colorSelect.addEventListener('keydown', e => e.stopPropagation());

colorSelect.addEventListener('change', () => {
    colorMode = colorSelect.value as ColorMode;
    try { window.localStorage?.setItem(COLOR_MODE_KEY, colorMode); } catch { /* no storage */ }
    applyColorMode();
    scheduleRender();
});

/** Color the points by the chosen value (or white), and show its legend. */
function applyColorMode(): void {
    colorSelect.value = colorMode;
    const values = valuesOf(colorMode);
    const known = values.length === pathMeshes.length && values.length > 0;
    colorHint.style.display = colorMode !== 'none' && !known ? 'block' : 'none';
    if (!known) {
        legend.style.display = 'none';
        applyPathColors();
        return;
    }
    let lo = Infinity, hi = -Infinity;
    for (const v of values) {
        // the last point repeats its segment's value: no need to skip it
        for (let j = 0; j < v.length; j++) {
            if (Number.isFinite(v[j])) { lo = Math.min(lo, v[j]); hi = Math.max(hi, v[j]); }
        }
    }
    const span = hi - lo;
    const tmp = new THREE.Color();
    values.forEach((v, i) => {
        const attr = pathMeshes[i].geometry.getAttribute('color') as THREE.BufferAttribute;
        const arr = attr.array as Float32Array;
        for (let j = 0; j < v.length; j++) {
            rampColor(span > 1e-12 ? (v[j] - lo) / span : 0.5, tmp);
            for (let c = 0; c < 4; c++) {
                arr[(j * 4 + c) * 3] = tmp.r; arr[(j * 4 + c) * 3 + 1] = tmp.g; arr[(j * 4 + c) * 3 + 2] = tmp.b;
            }
        }
        attr.needsUpdate = true;
    });
    const unit = COLOR_MODES.find(m => m.mode === colorMode)!.unit;
    legendMin.textContent = formatValue(lo);
    legendMax.textContent = span > 1e-12 ? formatValue(hi) : '';
    legendUnit.textContent = span > 1e-12 ? unit : `${unit} (all the same)`;
    legend.style.display = 'flex';
    applyPathColors();
}
applyColorMode();

// ---- Selecting paths ----
//
// Clicking a path selects it (Shift, Ctrl or Cmd + click adds it or takes it away; a click
// beside the paths or Esc clears the selection). Only where enableSelection() is called: the
// browser viewer and the VS Code preview, which tell the Python library what is selected
// (python -m gcoordinator selection).

const SELECTED_COLOR = 0xff9933;
const SELECTED_COLOR_ON_RAMP = 0xff3df0;
const CLICK_MOVE_PX = 4;               // a drag (rotating the view) is not a click
const selected = new Set<number>();
let selectionListener: ((paths: number[], version: number) => void) | null = null;
let dataVersion = -1;                  // the shown data's version, when the host sends one
let selectionLabel: HTMLElement | null = null;
const raycaster = new THREE.Raycaster();

export function enableSelection(onChange: (paths: number[], version: number) => void): void {
    selectionListener = onChange;
    selectionLabel = document.createElement('div');
    selectionLabel.id = 'selection';
    selectionLabel.style.cssText = 'position:absolute; left:12px; bottom:12px; padding:6px 10px; '
        + 'border-radius:4px; background:rgba(0,0,0,0.6); color:#ddd; font-size:12px; '
        + 'pointer-events:none; display:none; max-width:60%;';
    container.appendChild(selectionLabel);
    showSelection();
}

/** Select these paths (indices into the shown paths), without telling the listener. */
export function setSelection(paths: number[]): void {
    selected.clear();
    for (const i of paths) {
        if (Number.isInteger(i) && i >= 0 && i < pathMeshes.length) { selected.add(i); }
    }
    showSelection();
    scheduleRender();
}

function selectionList(): number[] {
    return [...selected].sort((a, b) => a - b);
}

function showSelection(): void {
    applyPathColors();
    if (!selectionLabel) { return; }
    const list = selectionList();
    if (list.length === 0) {
        selectionLabel.style.display = 'none';
        return;
    }
    const shown = list.length > 12 ? list.slice(0, 12).join(', ') + ', ...' : list.join(', ');
    selectionLabel.textContent = `${list.length} path${list.length === 1 ? '' : 's'} selected: ${shown}`;
    selectionLabel.style.display = 'block';
}

function changeSelection(): void {
    showSelection();
    scheduleRender();
    selectionListener?.(selectionList(), dataVersion);
}

function pathAt(clientX: number, clientY: number): number | null {
    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(pathMeshes.filter(m => m.visible), false);
    for (const hit of hits) {
        // the top path may be drawn only in part (the curve slider)
        const mesh = hit.object as THREE.Mesh;
        const range = mesh.geometry.drawRange;
        if (hit.faceIndex !== undefined && hit.faceIndex !== null && Number.isFinite(range.count)
            && hit.faceIndex * 3 >= range.start + range.count) { continue; }
        return pathMeshes.indexOf(mesh);
    }
    return null;
}

let pressedAt: { x: number; y: number } | null = null;

renderer.domElement.addEventListener('pointerdown', (e: PointerEvent) => {
    pressedAt = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
});

renderer.domElement.addEventListener('pointerup', (e: PointerEvent) => {
    if (!selectionListener || !pressedAt || e.button !== 0) { return; }
    const moved = Math.hypot(e.clientX - pressedAt.x, e.clientY - pressedAt.y);
    pressedAt = null;
    if (moved > CLICK_MOVE_PX) { return; }
    const hit = pathAt(e.clientX, e.clientY);
    const adding = e.shiftKey || e.ctrlKey || e.metaKey;
    if (hit === null) {
        if (adding || selected.size === 0) { return; }
        selected.clear();
    } else if (adding) {
        if (selected.has(hit)) { selected.delete(hit); } else { selected.add(hit); }
    } else {
        selected.clear();
        selected.add(hit);
    }
    changeSelection();
});

window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (selectionListener && e.key === 'Escape' && selected.size > 0) {
        selected.clear();
        changeSelection();
    }
});

// ---- Animation loop ----

let _lastFrameTime = performance.now();

function animate(): void {
    requestAnimationFrame(animate);
    const now = performance.now();
    const delta = now - _lastFrameTime;
    _lastFrameTime = now;
    // The SpaceMouse can change the scene without moving the camera (hiding the
    // orbit sphere), which no 'change' event would report.
    if (applySpaceMouseToCamera(camera, controls, delta)) { scheduleRender(); }
    controls.update(); // fires 'change' events during damping, keeping needsRender true
    if (needsRender) {
        renderer.render(scene, camera);
        needsRender = false;
    }
}
animate();

// ---- Resize handler ----

window.addEventListener('resize', () => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    travelLineMaterials.forEach(mat => mat.resolution.set(w, h));
    scheduleRender();
});
