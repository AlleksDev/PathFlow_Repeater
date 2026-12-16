"use strict";
// PathFlow Repeater — Figma Plugin Sandbox Logic
// Compiled directly via `tsc` without external bundlers (no module imports/exports).
figma.showUI(__html__, { width: 340, height: 620, themeColors: true });
// ============================================================================
// Geometry & Arc-Length Sampling
// ============================================================================
const SAMPLES_PER_SEGMENT = 80;
const CONTOUR_SAMPLES = 200;
const MAX_AUTOFILL_ITEMS = 500;
function transformPoint(t, p) {
    return {
        x: t[0][0] * p.x + t[0][1] * p.y + t[0][2],
        y: t[1][0] * p.x + t[1][1] * p.y + t[1][2],
    };
}
function transformVector(t, v) {
    return {
        x: t[0][0] * v.x + t[0][1] * v.y,
        y: t[1][0] * v.x + t[1][1] * v.y,
    };
}
function evalCubic(p0, p1, p2, p3, t) {
    const u = 1 - t;
    const tt = t * t;
    const uu = u * u;
    const uuu = uu * u;
    const ttt = tt * t;
    return {
        x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
        y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
    };
}
function evalCubicDerivative(p0, p1, p2, p3, t) {
    const u = 1 - t;
    return {
        x: 3 * u * u * (p1.x - p0.x) +
            6 * u * t * (p2.x - p1.x) +
            3 * t * t * (p3.x - p2.x),
        y: 3 * u * u * (p1.y - p0.y) +
            6 * u * t * (p2.y - p1.y) +
            3 * t * t * (p3.y - p2.y),
    };
}
function buildCubicSegment(p0, p1, p2, p3, cumStart) {
    const isLine = Math.abs(p1.x - p0.x) < 1e-6 &&
        Math.abs(p1.y - p0.y) < 1e-6 &&
        Math.abs(p2.x - p3.x) < 1e-6 &&
        Math.abs(p2.y - p3.y) < 1e-6;
    if (isLine) {
        const length = Math.hypot(p3.x - p0.x, p3.y - p0.y);
        return {
            p0,
            p1,
            p2,
            p3,
            isLine: true,
            length,
            cumStart,
            cumEnd: cumStart + length,
            lutT: [0, 1],
            lutS: [0, length],
        };
    }
    const lutT = new Array(SAMPLES_PER_SEGMENT + 1);
    const lutS = new Array(SAMPLES_PER_SEGMENT + 1);
    lutT[0] = 0;
    lutS[0] = 0;
    let prev = p0;
    let acc = 0;
    for (let i = 1; i <= SAMPLES_PER_SEGMENT; i++) {
        const t = i / SAMPLES_PER_SEGMENT;
        const pt = evalCubic(p0, p1, p2, p3, t);
        acc += Math.hypot(pt.x - prev.x, pt.y - prev.y);
        lutT[i] = t;
        lutS[i] = acc;
        prev = pt;
    }
    return {
        p0,
        p1,
        p2,
        p3,
        isLine: false,
        length: acc,
        cumStart,
        cumEnd: cumStart + acc,
        lutT,
        lutS,
    };
}
function buildSampledPath(pathNode) {
    const net = pathNode.vectorNetwork;
    const verts = net.vertices;
    const rawSegs = net.segments;
    const absT = pathNode.absoluteTransform;
    if (!rawSegs || rawSegs.length === 0) {
        return { segments: [], totalLength: 0, isClosed: false };
    }
    // Build adjacency list to traverse connected segments in order
    const adj = new Map();
    for (let i = 0; i < rawSegs.length; i++) {
        const s = rawSegs[i];
        if (!adj.has(s.start))
            adj.set(s.start, []);
        if (!adj.has(s.end))
            adj.set(s.end, []);
        adj.get(s.start).push(i);
        adj.get(s.end).push(i);
    }
    const used = new Array(rawSegs.length).fill(false);
    const orderedSegs = [];
    function findStartVertex() {
        for (const [vIdx, segIndices] of adj.entries()) {
            const unusedCount = segIndices.filter((idx) => !used[idx]).length;
            if (unusedCount === 1)
                return vIdx;
        }
        for (let i = 0; i < rawSegs.length; i++) {
            if (!used[i])
                return rawSegs[i].start;
        }
        return 0;
    }
    let remaining = rawSegs.length;
    let firstSubpathStart = -1;
    let lastSubpathEnd = -1;
    let subpathCount = 0;
    while (remaining > 0) {
        let currV = findStartVertex();
        subpathCount++;
        if (subpathCount === 1)
            firstSubpathStart = currV;
        while (true) {
            const candidates = adj.get(currV) || [];
            const nextIdx = candidates.find((idx) => !used[idx]);
            if (nextIdx === undefined)
                break;
            used[nextIdx] = true;
            remaining--;
            const seg = rawSegs[nextIdx];
            const reversed = seg.start !== currV;
            orderedSegs.push({ seg, reversed });
            currV = reversed ? seg.start : seg.end;
            lastSubpathEnd = currV;
        }
    }
    const segments = [];
    let cumLength = 0;
    for (const { seg, reversed } of orderedSegs) {
        const vStart = verts[reversed ? seg.end : seg.start];
        const vEnd = verts[reversed ? seg.start : seg.end];
        const tStart = reversed ? seg.tangentEnd : seg.tangentStart;
        const tEnd = reversed ? seg.tangentStart : seg.tangentEnd;
        const p0 = transformPoint(absT, vStart);
        const p3 = transformPoint(absT, vEnd);
        const d1 = transformVector(absT, tStart || { x: 0, y: 0 });
        const d2 = transformVector(absT, tEnd || { x: 0, y: 0 });
        const p1 = { x: p0.x + d1.x, y: p0.y + d1.y };
        const p2 = { x: p3.x + d2.x, y: p3.y + d2.y };
        const cubic = buildCubicSegment(p0, p1, p2, p3, cumLength);
        if (cubic.length > 1e-6) {
            segments.push(cubic);
            cumLength = cubic.cumEnd;
        }
    }
    const isClosed = subpathCount === 1 && firstSubpathStart === lastSubpathEnd && segments.length > 0;
    return { segments, totalLength: cumLength, isClosed };
}
function sampleSegmentAtLocalS(seg, localS) {
    const clampedS = Math.max(0, Math.min(seg.length, localS));
    if (seg.isLine) {
        const t = seg.length > 1e-9 ? clampedS / seg.length : 0;
        const x = seg.p0.x + (seg.p3.x - seg.p0.x) * t;
        const y = seg.p0.y + (seg.p3.y - seg.p0.y) * t;
        const angleDeg = (Math.atan2(seg.p3.y - seg.p0.y, seg.p3.x - seg.p0.x) * 180) / Math.PI;
        return { x, y, angleDeg };
    }
    // Binary search in arc-length LUT
    const lutS = seg.lutS;
    const lutT = seg.lutT;
    let lo = 0;
    let hi = lutS.length - 1;
    while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (lutS[mid] <= clampedS) {
            lo = mid;
        }
        else {
            hi = mid;
        }
    }
    const s0 = lutS[lo];
    const s1 = lutS[hi];
    const frac = s1 - s0 > 1e-9 ? (clampedS - s0) / (s1 - s0) : 0;
    const t = lutT[lo] + (lutT[hi] - lutT[lo]) * frac;
    const pos = evalCubic(seg.p0, seg.p1, seg.p2, seg.p3, t);
    let deriv = evalCubicDerivative(seg.p0, seg.p1, seg.p2, seg.p3, t);
    // Fallback if derivative is near zero at an endpoint or cusp
    if (Math.hypot(deriv.x, deriv.y) < 1e-5) {
        const eps = t < 0.5 ? 1e-3 : -1e-3;
        deriv = evalCubicDerivative(seg.p0, seg.p1, seg.p2, seg.p3, Math.max(0, Math.min(1, t + eps)));
    }
    const angleDeg = (Math.atan2(deriv.y, deriv.x) * 180) / Math.PI;
    return { x: pos.x, y: pos.y, angleDeg };
}
function samplePathAtDistance(path, s) {
    if (path.segments.length === 0) {
        return { x: 0, y: 0, angleDeg: 0 };
    }
    let targetS = s;
    if (path.isClosed && path.totalLength > 0) {
        targetS = ((s % path.totalLength) + path.totalLength) % path.totalLength;
    }
    else {
        targetS = Math.max(0, Math.min(path.totalLength, s));
    }
    // Binary search segment
    let lo = 0;
    let hi = path.segments.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (path.segments[mid].cumEnd < targetS) {
            lo = mid + 1;
        }
        else {
            hi = mid;
        }
    }
    const seg = path.segments[lo];
    return sampleSegmentAtLocalS(seg, targetS - seg.cumStart);
}
function buildContourPath(pathA, pathB, flipB) {
    if (pathA.totalLength < 1e-6 || pathB.totalLength < 1e-6) {
        return { points: [], totalLength: 0, isClosed: false };
    }
    const a0 = samplePathAtDistance(pathA, 0);
    const a1 = samplePathAtDistance(pathA, pathA.totalLength);
    const b0 = samplePathAtDistance(pathB, 0);
    const b1 = samplePathAtDistance(pathB, pathB.totalLength);
    const directDist = Math.hypot(a0.x - b0.x, a0.y - b0.y) + Math.hypot(a1.x - b1.x, a1.y - b1.y);
    const reverseDist = Math.hypot(a0.x - b1.x, a0.y - b1.y) + Math.hypot(a1.x - b0.x, a1.y - b0.y);
    const autoFlip = reverseDist < directDist;
    const effectiveFlip = flipB ? !autoFlip : autoFlip;
    const points = [];
    let cumS = 0;
    for (let k = 0; k <= CONTOUR_SAMPLES; k++) {
        const u = k / CONTOUR_SAMPLES;
        const uB = effectiveFlip ? 1 - u : u;
        const pA = samplePathAtDistance(pathA, u * pathA.totalLength);
        const pB = samplePathAtDistance(pathB, uB * pathB.totalLength);
        const mx = (pA.x + pB.x) / 2;
        const my = (pA.y + pB.y) / 2;
        const span = Math.hypot(pB.x - pA.x, pB.y - pA.y);
        if (k > 0) {
            const prev = points[k - 1];
            cumS += Math.hypot(mx - prev.x, my - prev.y);
        }
        points.push({ x: mx, y: my, span, cumS });
    }
    const isClosed = pathA.isClosed && pathB.isClosed;
    return { points, totalLength: cumS, isClosed };
}
function sampleContourAtDistance(contour, s) {
    const pts = contour.points;
    if (pts.length < 2) {
        return { x: 0, y: 0, angleDeg: 0, span: 1 };
    }
    let targetS = s;
    if (contour.isClosed && contour.totalLength > 0) {
        targetS = ((s % contour.totalLength) + contour.totalLength) % contour.totalLength;
    }
    else {
        targetS = Math.max(0, Math.min(contour.totalLength, s));
    }
    let lo = 0;
    let hi = pts.length - 1;
    while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (pts[mid].cumS <= targetS) {
            lo = mid;
        }
        else {
            hi = mid;
        }
    }
    const p0 = pts[lo];
    const p1 = pts[hi];
    const segLen = p1.cumS - p0.cumS;
    const frac = segLen > 1e-9 ? (targetS - p0.cumS) / segLen : 0;
    const x = lerp(p0.x, p1.x, frac);
    const y = lerp(p0.y, p1.y, frac);
    const span = lerp(p0.span, p1.span, frac);
    let dx = p1.x - p0.x;
    let dy = p1.y - p0.y;
    if (Math.hypot(dx, dy) < 1e-5) {
        const prevIdx = Math.max(0, lo - 1);
        const nextIdx = Math.min(pts.length - 1, hi + 1);
        dx = pts[nextIdx].x - pts[prevIdx].x;
        dy = pts[nextIdx].y - pts[prevIdx].y;
    }
    const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
    return { x, y, angleDeg, span };
}
// ============================================================================
// Color & Node Property Helpers
// ============================================================================
function hexToRgb(hex) {
    const clean = hex.replace('#', '').trim();
    const full = clean.length === 3
        ? clean
            .split('')
            .map((c) => c + c)
            .join('')
        : clean.padEnd(6, '0').slice(0, 6);
    const num = parseInt(full, 16);
    return {
        r: ((num >> 16) & 255) / 255,
        g: ((num >> 8) & 255) / 255,
        b: (num & 255) / 255,
    };
}
function lerp(a, b, t) {
    return a + (b - a) * t;
}
function lerpRgb(c1, c2, t) {
    return {
        r: lerp(c1.r, c2.r, t),
        g: lerp(c1.g, c2.g, t),
        b: lerp(c1.b, c2.b, t),
    };
}
function sampleColorStops(stops, t) {
    var _a, _b, _c, _d, _e;
    if (!stops || stops.length === 0) {
        return { color: { r: 0, g: 0, b: 0 }, opacity: 1 };
    }
    const sorted = [...stops].sort((a, b) => a.position - b.position);
    const pct = Math.max(0, Math.min(100, t * 100));
    if (pct <= sorted[0].position || sorted.length === 1) {
        return {
            color: hexToRgb(sorted[0].color),
            opacity: Math.max(0, Math.min(1, (_a = sorted[0].opacity) !== null && _a !== void 0 ? _a : 1)),
        };
    }
    const last = sorted[sorted.length - 1];
    if (pct >= last.position) {
        return {
            color: hexToRgb(last.color),
            opacity: Math.max(0, Math.min(1, (_b = last.opacity) !== null && _b !== void 0 ? _b : 1)),
        };
    }
    for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i];
        const b = sorted[i + 1];
        if (pct >= a.position && pct <= b.position) {
            const span = b.position - a.position;
            const localT = span > 1e-6 ? (pct - a.position) / span : 0;
            const opA = Math.max(0, Math.min(1, (_c = a.opacity) !== null && _c !== void 0 ? _c : 1));
            const opB = Math.max(0, Math.min(1, (_d = b.opacity) !== null && _d !== void 0 ? _d : 1));
            return {
                color: lerpRgb(hexToRgb(a.color), hexToRgb(b.color), localT),
                opacity: lerp(opA, opB, localT),
            };
        }
    }
    return {
        color: hexToRgb(last.color),
        opacity: Math.max(0, Math.min(1, (_e = last.opacity) !== null && _e !== void 0 ? _e : 1)),
    };
}
function sampleNumericStops(stops, t) {
    if (!stops || stops.length === 0)
        return 1;
    const sorted = [...stops].sort((a, b) => a.position - b.position);
    const pct = Math.max(0, Math.min(100, t * 100));
    if (pct <= sorted[0].position || sorted.length === 1) {
        return sorted[0].value;
    }
    const last = sorted[sorted.length - 1];
    if (pct >= last.position) {
        return last.value;
    }
    for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i];
        const b = sorted[i + 1];
        if (pct >= a.position && pct <= b.position) {
            const span = b.position - a.position;
            const localT = span > 1e-6 ? (pct - a.position) / span : 0;
            return lerp(a.value, b.value, localT);
        }
    }
    return last.value;
}
function isClonableNode(node) {
    return typeof node.clone === 'function';
}
function getRepeaterSupport(node) {
    return {
        fills: 'fills' in node,
        strokes: 'strokes' in node,
        strokeWeight: 'strokeWeight' in node,
    };
}
function resizeNodeSafe(node, width, height) {
    const w = Math.max(0.01, width);
    const h = Math.max(0.01, height);
    if ('resizeWithoutConstraints' in node && typeof node.resizeWithoutConstraints === 'function') {
        node.resizeWithoutConstraints(w, h);
    }
    else if ('resize' in node && typeof node.resize === 'function') {
        node.resize(w, h);
    }
}
function getNodeCenterWorld(node) {
    const t = node.absoluteTransform;
    const cx = node.width / 2;
    const cy = node.height / 2;
    return {
        x: t[0][0] * cx + t[0][1] * cy + t[0][2],
        y: t[1][0] * cx + t[1][1] * cy + t[1][2],
    };
}
function moveNodeWorldDelta(node, dxWorld, dyWorld) {
    const parent = node.parent;
    if (!parent || parent.type === 'PAGE') {
        node.x += dxWorld;
        node.y += dyWorld;
        return;
    }
    if ('absoluteTransform' in parent) {
        const pt = parent.absoluteTransform;
        const det = pt[0][0] * pt[1][1] - pt[0][1] * pt[1][0];
        if (Math.abs(det) > 1e-8) {
            const localDx = (pt[1][1] * dxWorld - pt[0][1] * dyWorld) / det;
            const localDy = (-pt[1][0] * dxWorld + pt[0][0] * dyWorld) / det;
            node.x += localDx;
            node.y += localDy;
            return;
        }
    }
    node.x += dxWorld;
    node.y += dyWorld;
}
// ============================================================================
// Selection State & Disambiguation
// ============================================================================
let assignedPathId = null;
let assignedContourAId = null;
let assignedContourBId = null;
let assignedRepeaterId = null;
function summarizeNode(node) {
    return {
        id: node.id,
        name: node.name,
        type: node.type,
    };
}
function evaluateSelection() {
    const sel = figma.currentPage.selection;
    // ---- 3-node Contour Mode ----
    if (sel.length === 3) {
        assignedPathId = null;
        const vectors = sel.filter((n) => n.type === 'VECTOR');
        if (vectors.length < 2) {
            assignedContourAId = null;
            assignedContourBId = null;
            assignedRepeaterId = null;
            figma.ui.postMessage({
                type: 'selection-update',
                status: 'invalid',
                pathMode: 'contour',
                message: 'Para modo Contorno (3 nodos), al menos 2 deben ser trazos Vector.',
                nodes: sel.map(summarizeNode),
                pathId: null,
                contourAId: null,
                contourBId: null,
                repeaterId: null,
                pathLength: 0,
                repeaterSize: { width: 0, height: 0 },
                repeaterSupport: { fills: false, strokes: false, strokeWeight: false },
            });
            return;
        }
        const byId = new Map(sel.map((n) => [n.id, n]));
        let contourA = null;
        let contourB = null;
        let repeaterNode = null;
        // Preserve previous manual role assignment if still valid
        if (assignedContourAId &&
            assignedContourBId &&
            assignedRepeaterId &&
            byId.has(assignedContourAId) &&
            byId.has(assignedContourBId) &&
            byId.has(assignedRepeaterId) &&
            byId.get(assignedContourAId).type === 'VECTOR' &&
            byId.get(assignedContourBId).type === 'VECTOR') {
            contourA = byId.get(assignedContourAId);
            contourB = byId.get(assignedContourBId);
            repeaterNode = byId.get(assignedRepeaterId);
        }
        else if (vectors.length === 2) {
            contourA = vectors[0];
            contourB = vectors[1];
            repeaterNode = sel.find((n) => n.type !== 'VECTOR');
        }
        else {
            // All 3 are vectors: smallest bounding box area is likely the Repeater
            const sorted = [...vectors].sort((a, b) => a.width * a.height - b.width * b.height);
            repeaterNode = sorted[0];
            contourA = sorted[1];
            contourB = sorted[2];
        }
        assignedContourAId = contourA.id;
        assignedContourBId = contourB.id;
        assignedRepeaterId = repeaterNode.id;
        const sampledA = buildSampledPath(contourA);
        const sampledB = buildSampledPath(contourB);
        if (sampledA.segments.length === 0 ||
            sampledA.totalLength < 1e-3 ||
            sampledB.segments.length === 0 ||
            sampledB.totalLength < 1e-3) {
            figma.ui.postMessage({
                type: 'selection-update',
                status: 'invalid',
                pathMode: 'contour',
                message: 'Uno de los trazos de Contorno no tiene segmentos válidos o su longitud es 0.',
                nodes: sel.map(summarizeNode),
                pathId: null,
                contourAId: contourA.id,
                contourBId: contourB.id,
                repeaterId: repeaterNode.id,
                pathLength: 0,
                repeaterSize: { width: repeaterNode.width, height: repeaterNode.height },
                repeaterSupport: getRepeaterSupport(repeaterNode),
            });
            return;
        }
        if (!isClonableNode(repeaterNode)) {
            figma.ui.postMessage({
                type: 'selection-update',
                status: 'invalid',
                pathMode: 'contour',
                message: `El elemento "${repeaterNode.name}" (${repeaterNode.type}) no es clonable.`,
                nodes: sel.map(summarizeNode),
                pathId: null,
                contourAId: contourA.id,
                contourBId: contourB.id,
                repeaterId: repeaterNode.id,
                pathLength: 0,
                repeaterSize: { width: repeaterNode.width, height: repeaterNode.height },
                repeaterSupport: getRepeaterSupport(repeaterNode),
            });
            return;
        }
        const contour = buildContourPath(sampledA, sampledB, false);
        figma.ui.postMessage({
            type: 'selection-update',
            status: 'contour',
            pathMode: 'contour',
            message: `Modo Contorno: "${repeaterNode.name}" se escalará automáticamente entre "${contourA.name}" y "${contourB.name}".`,
            nodes: sel.map(summarizeNode),
            pathId: null,
            contourAId: contourA.id,
            contourBId: contourB.id,
            repeaterId: repeaterNode.id,
            pathLength: Math.round(contour.totalLength * 100) / 100,
            isClosed: contour.isClosed,
            repeaterSize: {
                width: Math.round(repeaterNode.width * 100) / 100,
                height: Math.round(repeaterNode.height * 100) / 100,
            },
            repeaterSupport: getRepeaterSupport(repeaterNode),
        });
        return;
    }
    // ---- 2-node Single Path Mode ----
    assignedContourAId = null;
    assignedContourBId = null;
    if (sel.length !== 2) {
        assignedPathId = null;
        assignedRepeaterId = null;
        figma.ui.postMessage({
            type: 'selection-update',
            status: 'invalid',
            pathMode: 'single',
            message: sel.length === 0
                ? 'Selecciona 2 elementos (Path + Repeater) o 3 elementos (2 Contornos + Repeater).'
                : sel.length === 1
                    ? `Solo hay 1 elemento seleccionado (${sel[0].name}). Selecciona 2 o 3 elementos.`
                    : `Hay ${sel.length} elementos seleccionados. Selecciona 2 (Path) o 3 (Contorno).`,
            nodes: sel.map(summarizeNode),
            pathId: null,
            contourAId: null,
            contourBId: null,
            repeaterId: null,
            pathLength: 0,
            repeaterSize: { width: 0, height: 0 },
            repeaterSupport: { fills: false, strokes: false, strokeWeight: false },
        });
        return;
    }
    const [a, b] = sel;
    const aIsVec = a.type === 'VECTOR';
    const bIsVec = b.type === 'VECTOR';
    if (!aIsVec && !bIsVec) {
        assignedPathId = null;
        assignedRepeaterId = null;
        figma.ui.postMessage({
            type: 'selection-update',
            status: 'invalid',
            message: 'Ninguno de los 2 elementos seleccionados es un trazo Vector para usar como Path.',
            nodes: sel.map(summarizeNode),
            pathId: null,
            repeaterId: null,
            pathLength: 0,
            repeaterSize: { width: 0, height: 0 },
            repeaterSupport: { fills: false, strokes: false, strokeWeight: false },
        });
        return;
    }
    let pathNode;
    let repeaterNode;
    let needsDisambiguation = false;
    if (aIsVec && bIsVec) {
        needsDisambiguation = true;
        // Preserve previous manual choice if both IDs are still in the selection
        if (assignedPathId === b.id && assignedRepeaterId === a.id) {
            pathNode = b;
            repeaterNode = a;
        }
        else if (assignedPathId === a.id && assignedRepeaterId === b.id) {
            pathNode = a;
            repeaterNode = b;
        }
        else {
            // Heuristic: larger bounding box is likely the Path
            const areaA = a.width * a.height;
            const areaB = b.width * b.height;
            if (areaB > areaA) {
                pathNode = b;
                repeaterNode = a;
            }
            else {
                pathNode = a;
                repeaterNode = b;
            }
        }
    }
    else if (aIsVec) {
        pathNode = a;
        repeaterNode = b;
    }
    else {
        pathNode = b;
        repeaterNode = a;
    }
    assignedPathId = pathNode.id;
    assignedRepeaterId = repeaterNode.id;
    const sampled = buildSampledPath(pathNode);
    if (sampled.segments.length === 0 || sampled.totalLength < 1e-3) {
        figma.ui.postMessage({
            type: 'selection-update',
            status: 'invalid',
            message: `El Path "${pathNode.name}" no tiene segmentos válidos o su longitud es 0.`,
            nodes: sel.map(summarizeNode),
            pathId: pathNode.id,
            repeaterId: repeaterNode.id,
            pathLength: 0,
            repeaterSize: { width: repeaterNode.width, height: repeaterNode.height },
            repeaterSupport: getRepeaterSupport(repeaterNode),
        });
        return;
    }
    if (!isClonableNode(repeaterNode)) {
        figma.ui.postMessage({
            type: 'selection-update',
            status: 'invalid',
            message: `El elemento "${repeaterNode.name}" (${repeaterNode.type}) no es clonable.`,
            nodes: sel.map(summarizeNode),
            pathId: pathNode.id,
            repeaterId: repeaterNode.id,
            pathLength: Math.round(sampled.totalLength * 100) / 100,
            repeaterSize: { width: repeaterNode.width, height: repeaterNode.height },
            repeaterSupport: getRepeaterSupport(repeaterNode),
        });
        return;
    }
    figma.ui.postMessage({
        type: 'selection-update',
        status: needsDisambiguation ? 'disambiguate' : 'ready',
        message: needsDisambiguation
            ? 'Se detectaron 2 vectores. Confirma o intercambia cuál es el Path y cuál el Repeater.'
            : `Listo: "${repeaterNode.name}" sobre "${pathNode.name}"`,
        nodes: sel.map(summarizeNode),
        pathId: pathNode.id,
        repeaterId: repeaterNode.id,
        pathLength: Math.round(sampled.totalLength * 100) / 100,
        isClosed: sampled.isClosed,
        repeaterSize: {
            width: Math.round(repeaterNode.width * 100) / 100,
            height: Math.round(repeaterNode.height * 100) / 100,
        },
        repeaterSupport: getRepeaterSupport(repeaterNode),
    });
}
// ============================================================================
// Distance Computation along Path
// ============================================================================
function computeDistances(totalLength, isClosed, cfg) {
    const L = totalLength;
    const distances = [];
    if (cfg.repeatMode === 'autofill') {
        const baseStep = Math.max(0.5, cfg.spacing);
        let s = 0;
        let step = baseStep;
        let idx = 0;
        while (s <= L + 0.001 && idx < MAX_AUTOFILL_ITEMS) {
            distances.push(s);
            if (cfg.spacingProgEnabled && idx > 0) {
                if (cfg.spacingProgUnit === 'px') {
                    step = Math.max(0.5, step + cfg.spacingProgValue);
                }
                else {
                    step = Math.max(0.5, step * (1 + cfg.spacingProgValue / 100));
                }
            }
            s += step;
            idx++;
        }
        return distances;
    }
    // Mode A: Fixed count
    const count = Math.max(1, Math.min(MAX_AUTOFILL_ITEMS, Math.round(cfg.count)));
    if (count === 1) {
        distances.push(0);
        return distances;
    }
    if (cfg.autoDistribute) {
        const gapCount = count - 1;
        if (!cfg.spacingProgEnabled || cfg.spacingProgValue === 0) {
            const step = L / gapCount;
            for (let i = 0; i < count; i++) {
                distances.push(i * step);
            }
            return distances;
        }
        // Distribute end-to-end respecting progressive spacing weights
        const weights = [];
        let w = 1;
        for (let i = 0; i < gapCount; i++) {
            weights.push(Math.max(0.05, w));
            if (cfg.spacingProgUnit === '%') {
                w = Math.max(0.05, w * (1 + cfg.spacingProgValue / 100));
            }
            else {
                // Normalize px progression relative to average gap
                const avgGap = L / gapCount;
                const deltaRatio = avgGap > 0 ? cfg.spacingProgValue / avgGap : 0;
                w = Math.max(0.05, w + deltaRatio);
            }
        }
        const weightSum = weights.reduce((acc, val) => acc + val, 0);
        let s = 0;
        distances.push(0);
        for (let i = 0; i < gapCount; i++) {
            s += (weights[i] / weightSum) * L;
            distances.push(s);
        }
        return distances;
    }
    // Fixed count + fixed spacing
    let s = 0;
    let step = Math.max(0, cfg.spacing);
    for (let i = 0; i < count; i++) {
        if (!isClosed && s > L + 0.001) {
            break;
        }
        distances.push(s);
        if (cfg.spacingProgEnabled && i > 0) {
            if (cfg.spacingProgUnit === 'px') {
                step = Math.max(0, step + cfg.spacingProgValue);
            }
            else {
                step = Math.max(0, step * (1 + cfg.spacingProgValue / 100));
            }
        }
        s += step;
    }
    return distances;
}
// ============================================================================
// Generation Pipeline
// ============================================================================
async function generateRepeater(cfg) {
    var _a;
    const repeaterRaw = await figma.getNodeByIdAsync(cfg.repeaterId);
    if (!repeaterRaw || repeaterRaw.type === 'DOCUMENT' || repeaterRaw.type === 'PAGE') {
        figma.notify('Error: El elemento Repeater no es válido.', { error: true });
        return;
    }
    const repeaterNode = repeaterRaw;
    if (!isClonableNode(repeaterNode)) {
        figma.notify(`Error: "${repeaterNode.name}" no se puede clonar.`, { error: true });
        return;
    }
    const isContour = cfg.pathMode === 'contour';
    let singlePath = null;
    let contourPath = null;
    let pathNodesToToggle = [];
    let referenceParent = null;
    let labelName = '';
    if (isContour) {
        const rawA = cfg.contourAId ? await figma.getNodeByIdAsync(cfg.contourAId) : null;
        const rawB = cfg.contourBId ? await figma.getNodeByIdAsync(cfg.contourBId) : null;
        if (!rawA || rawA.type !== 'VECTOR' || !rawB || rawB.type !== 'VECTOR') {
            figma.notify('Error: Contorno A y Contorno B deben ser nodos Vector válidos.', { error: true });
            return;
        }
        const vecA = rawA;
        const vecB = rawB;
        const sampledA = buildSampledPath(vecA);
        const sampledB = buildSampledPath(vecB);
        if (sampledA.segments.length === 0 ||
            sampledA.totalLength < 1e-3 ||
            sampledB.segments.length === 0 ||
            sampledB.totalLength < 1e-3) {
            figma.notify('Error: Los trazos de Contorno deben tener longitud mayor a 0.', { error: true });
            return;
        }
        contourPath = buildContourPath(sampledA, sampledB, Boolean(cfg.flipContourB));
        if (contourPath.totalLength < 1e-3) {
            figma.notify('Error: La línea media del contorno tiene longitud 0.', { error: true });
            return;
        }
        pathNodesToToggle = [vecA, vecB];
        referenceParent = vecA.parent;
        labelName = `Contorno (${vecA.name} / ${vecB.name})`;
    }
    else {
        const pathRaw = await figma.getNodeByIdAsync(cfg.pathId);
        if (!pathRaw || pathRaw.type !== 'VECTOR') {
            figma.notify('Error: El Path seleccionado no es un nodo Vector válido.', { error: true });
            return;
        }
        const pathNode = pathRaw;
        singlePath = buildSampledPath(pathNode);
        if (singlePath.segments.length === 0 || singlePath.totalLength < 1e-3) {
            figma.notify('Error: El Path no tiene segmentos o su longitud es 0.', { error: true });
            return;
        }
        pathNodesToToggle = [pathNode];
        referenceParent = pathNode.parent;
        labelName = `"${pathNode.name}"`;
    }
    const totalLen = isContour ? contourPath.totalLength : singlePath.totalLength;
    const closed = isContour ? contourPath.isClosed : singlePath.isClosed;
    const distances = computeDistances(totalLen, closed, cfg);
    if (distances.length === 0) {
        figma.notify('No se pudo generar ningún elemento con los parámetros actuales.', { error: true });
        return;
    }
    const baseW = repeaterNode.width;
    const baseH = repeaterNode.height;
    const aspectRatio = baseW > 1e-6 ? baseH / baseW : 1;
    const invAspectRatio = baseH > 1e-6 ? baseW / baseH : 1;
    let baseStrokeWeight = 1;
    if ('strokeWeight' in repeaterNode && repeaterNode.strokeWeight !== figma.mixed) {
        baseStrokeWeight = repeaterNode.strokeWeight;
    }
    // Determine target container for generated clones
    const targetParent = referenceParent && 'appendChild' in referenceParent && referenceParent.type !== 'INSTANCE'
        ? referenceParent
        : figma.currentPage;
    const clones = [];
    const total = distances.length;
    for (let i = 0; i < total; i++) {
        const t = total > 1 ? i / (total - 1) : 0;
        const sample = isContour
            ? sampleContourAtDistance(contourPath, distances[i])
            : samplePathAtDistance(singlePath, distances[i]);
        const clone = repeaterNode.clone();
        targetParent.appendChild(clone);
        // 1. Size / Scale (automatic contour envelope OR manual scale)
        if (isContour) {
            const span = Math.max(0.01, (_a = sample.span) !== null && _a !== void 0 ? _a : baseH);
            const targetH = span;
            const targetW = cfg.contourLockAspect ? targetH * invAspectRatio : baseW;
            resizeNodeSafe(clone, targetW, targetH);
        }
        else if (cfg.scaleEnabled) {
            let targetW = baseW;
            let targetH = baseH;
            if (cfg.scaleMode === 'startEnd') {
                const valX = lerp(cfg.scaleStartX, cfg.scaleEndX, t);
                const valY = cfg.lockAspectRatio ? valX : lerp(cfg.scaleStartY, cfg.scaleEndY, t);
                if (cfg.scaleUnit === '%') {
                    targetW = baseW * (valX / 100);
                    targetH = cfg.lockAspectRatio ? targetW * aspectRatio : baseH * (valY / 100);
                }
                else {
                    targetW = valX;
                    targetH = cfg.lockAspectRatio ? targetW * aspectRatio : valY;
                }
            }
            else {
                // Step variation
                if (cfg.scaleUnit === '%') {
                    targetW = baseW * Math.pow(1 + cfg.scaleStepX / 100, i);
                    targetH = cfg.lockAspectRatio
                        ? targetW * aspectRatio
                        : baseH * Math.pow(1 + cfg.scaleStepY / 100, i);
                }
                else {
                    targetW = baseW + i * cfg.scaleStepX;
                    targetH = cfg.lockAspectRatio
                        ? targetW * aspectRatio
                        : baseH + i * cfg.scaleStepY;
                }
            }
            resizeNodeSafe(clone, targetW, targetH);
        }
        // 2. Rotation (Figma rotation is CCW in degrees; curve tangent angleDeg is CW in screen coords)
        if ('rotation' in clone) {
            const baseAngle = cfg.followCurve ? -sample.angleDeg : 0;
            const incAngle = -i * cfg.incrementalRotation;
            clone.rotation = baseAngle + incAngle;
        }
        // 3. Position + Offset (align clone center to curve point + offset)
        const offsetXPx = cfg.offsetUnit === '%' ? (cfg.offsetX / 100) * baseW : cfg.offsetX;
        const offsetYPx = cfg.offsetUnit === '%' ? (cfg.offsetY / 100) * baseH : cfg.offsetY;
        const targetX = sample.x + offsetXPx;
        const targetY = sample.y + offsetYPx;
        const currentCenter = getNodeCenterWorld(clone);
        moveNodeWorldDelta(clone, targetX - currentCenter.x, targetY - currentCenter.y);
        // 4. Progressive Appearance (multi-stop)
        if (cfg.fillEnabled && 'fills' in clone) {
            const sampledFill = sampleColorStops(cfg.fillStops, t);
            clone.fills = [{ type: 'SOLID', color: sampledFill.color, opacity: sampledFill.opacity }];
        }
        if (cfg.strokeColorEnabled && 'strokes' in clone) {
            const sampledStroke = sampleColorStops(cfg.strokeStops, t);
            clone.strokes = [{ type: 'SOLID', color: sampledStroke.color, opacity: sampledStroke.opacity }];
            if ('strokeWeight' in clone && clone.strokeWeight === 0 && !cfg.strokeWeightEnabled) {
                clone.strokeWeight = 1;
            }
        }
        if (cfg.strokeWeightEnabled && 'strokeWeight' in clone) {
            let weight = baseStrokeWeight;
            if (cfg.strokeWeightMode === 'stops') {
                const val = sampleNumericStops(cfg.strokeWeightStops, t);
                weight = cfg.strokeWeightUnit === 'px' ? val : baseStrokeWeight * (val / 100);
            }
            else {
                if (cfg.strokeWeightUnit === 'px') {
                    weight = baseStrokeWeight + i * cfg.strokeWeightStep;
                }
                else {
                    weight = baseStrokeWeight * Math.pow(1 + cfg.strokeWeightStep / 100, i);
                }
            }
            clone.strokeWeight = Math.max(0, weight);
        }
        clones.push(clone);
    }
    // Group generated elements for clean layer management and single-step undo
    const group = figma.group(clones, targetParent);
    group.name = isContour
        ? `PathFlow Contour (${clones.length})`
        : `PathFlow Repeater (${clones.length})`;
    // Path visibility
    for (const pNode of pathNodesToToggle) {
        pNode.visible = cfg.keepPathVisible;
    }
    figma.currentPage.selection = [group];
    figma.notify(`✓ Generados ${clones.length} elementos sobre ${labelName}.`);
}
// ============================================================================
// Event Listeners
// ============================================================================
figma.on('selectionchange', () => {
    evaluateSelection();
});
figma.ui.onmessage = async (msg) => {
    if (msg.type === 'init') {
        evaluateSelection();
        return;
    }
    if (msg.type === 'swap-roles' && assignedPathId && assignedRepeaterId) {
        const tmp = assignedPathId;
        assignedPathId = assignedRepeaterId;
        assignedRepeaterId = tmp;
        evaluateSelection();
        return;
    }
    if (msg.type === 'set-roles' && msg.pathId && msg.repeaterId) {
        assignedPathId = msg.pathId;
        assignedRepeaterId = msg.repeaterId;
        evaluateSelection();
        return;
    }
    if (msg.type === 'set-contour-roles' && msg.contourAId && msg.contourBId && msg.repeaterId) {
        assignedContourAId = msg.contourAId;
        assignedContourBId = msg.contourBId;
        assignedRepeaterId = msg.repeaterId;
        evaluateSelection();
        return;
    }
    if (msg.type === 'generate' && msg.config) {
        try {
            await generateRepeater(msg.config);
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            figma.notify(`Error al generar: ${message}`, { error: true });
        }
    }
};
