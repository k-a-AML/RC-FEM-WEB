let wasm = null;

function copyFloatSlice(ptrBytes, count) {
  if (!wasm || count <= 0 || ptrBytes === 0) return new Float32Array(0);
  const start = ptrBytes >> 2;
  return new Float32Array(wasm.HEAPF32.subarray(start, start + count));
}

function copyUint32Slice(ptrBytes, count) {
  if (!wasm || count <= 0 || ptrBytes === 0) return new Uint32Array(0);
  const start = ptrBytes >> 2;
  return new Uint32Array(wasm.HEAPU32.subarray(start, start + count));
}

function extractFramePayload(includeTopology) {
  if (!wasm) throw new Error('Wasm module is not loaded.');
  const nodeCount = wasm._GetNodeCount();
  const rebarVertCount = wasm._GetRebarVertexCount();
  const maxCrackSegs = wasm._GetMaxCrackSegments();

  const concretePositions = copyFloatSlice(wasm._GetConcretePositionsPtr(), nodeCount * 3);
  const concreteColors = copyFloatSlice(wasm._GetConcreteColorsPtr(), nodeCount * 4);
  const rebarPositions = copyFloatSlice(wasm._GetRebarPositionsPtr(), rebarVertCount * 3);
  const rebarColors = copyFloatSlice(wasm._GetRebarColorsPtr(), rebarVertCount * 3);
  const crackTexData = copyFloatSlice(wasm._GetCrackTextureDataPtr(), maxCrackSegs * 2 * 4);
  // [2026-12-31] 修正: 収束診断テレメトリ拡張 (32 -> 36 floats)
  const telemetry = copyFloatSlice(wasm._GetTelemetryPtr(), 36);

  const transferables = [
    concretePositions.buffer,
    concreteColors.buffer,
    rebarPositions.buffer,
    rebarColors.buffer,
    crackTexData.buffer,
    telemetry.buffer,
  ];

  const payload = {
    nodeCount,
    rebarVertCount,
    maxCrackSegs,
    concretePositions,
    concreteColors,
    rebarPositions,
    rebarColors,
    crackTexData,
    telemetry,
  };

  if (includeTopology) {
    const surfaceIdxCount = wasm._GetSurfaceIndexCount();
    const rebarIdxCount = wasm._GetRebarIndexCount();
    const surfaceIndices = copyUint32Slice(wasm._GetSurfaceIndicesPtr(), surfaceIdxCount);
    const rebarIndices = copyUint32Slice(wasm._GetRebarIndicesPtr(), rebarIdxCount);
    const rebarNormals = copyFloatSlice(wasm._GetRebarNormalsPtr(), rebarVertCount * 3);

    payload.surfaceIndices = surfaceIndices;
    payload.rebarIndices = rebarIndices;
    payload.rebarNormals = rebarNormals;
    transferables.push(surfaceIndices.buffer, rebarIndices.buffer, rebarNormals.buffer);
  }

  return { payload, transferables };
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  try {
    if (msg.type === 'load') {
      const mod = await import(msg.wasmJsUrl);
      const factory = mod.default || mod.createRcFemModule;
      if (typeof factory !== 'function') {
        throw new Error('Wasm module factory (createRcFemModule) was not found.');
      }
      wasm = await factory({
        locateFile: (path) => new URL(path, msg.wasmJsUrl).href,
      });
      self.postMessage({ type: 'loaded' });
      return;
    }

    if (!wasm) {
      throw new Error('Wasm solver is not initialized.');
    }

    if (msg.type === 'initPreset') {
      const status = wasm._InitPresetSpecimen(msg.presetId);
      if (status !== 0) {
        throw new Error(`InitPresetSpecimen failed with status ${status}`);
      }
      wasm._SetDeformationScale(msg.deformationScale);
      wasm._RefreshDisplayField(msg.displayMode);
      const { payload, transferables } = extractFramePayload(true);
      self.postMessage({ type: 'presetInitialized', presetId: msg.presetId, ...payload }, transferables);
      return;
    }

    if (msg.type === 'step') {
      const t0 = performance.now();
      const status = wasm._StepLoading(msg.deltaDispMm, msg.displayMode);
      const elapsedMs = performance.now() - t0;
      const { payload, transferables } = extractFramePayload(false);
      self.postMessage({ type: 'stepResult', status, elapsedMs, ...payload }, transferables);
      return;
    }

    if (msg.type === 'reset') {
      wasm._ResetSimulation();
      wasm._RefreshDisplayField(msg.displayMode);
      const { payload, transferables } = extractFramePayload(false);
      self.postMessage({ type: 'resetDone', ...payload }, transferables);
      return;
    }

    if (msg.type === 'refreshDisplay') {
      wasm._RefreshDisplayField(msg.displayMode);
      const { payload, transferables } = extractFramePayload(false);
      self.postMessage({ type: 'displayRefreshed', ...payload }, transferables);
      return;
    }

    if (msg.type === 'setDeformationScale') {
      wasm._SetDeformationScale(msg.scale);
      const { payload, transferables } = extractFramePayload(false);
      self.postMessage({ type: 'scaleUpdated', ...payload }, transferables);
      return;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    self.postMessage({ type: 'error', message });
  }
};
