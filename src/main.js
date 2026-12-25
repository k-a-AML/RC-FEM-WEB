import {
  DisplayFieldMode,
  SPECIMEN_PRESETS,
  unpackTelemetry,
} from './presets.js';
import { SceneManager } from './visual/sceneManager.js';
import { LoadDeflectionChart } from './ui/pdChart.js';
import { exportCsv, getStatusSummary } from './ui/csvExporter.js';

class RcBeamWebApp {
  constructor() {
    this.currentPreset = SPECIMEN_PRESETS[0];
    this.displayMode = DisplayFieldMode.Sigma1_Tensile;
    this.deformationScale = 6.0;
    this.showContour = true;
    this.showCracks = true;
    this.xRayAlpha = 0.82;

    this.isBusy = true;
    this.isAutoLoading = false;
    this.isPausing = false;
    this.stepIndex = 0;
    this.lastTelemetry = null;

    this.presetButtons = [];
    this.fieldButtons = new Map();
    this.historySeries = [];
    this.stepLogs = [];

    this.currentSeries = {
      label: this.currentPreset.shortName,
      color: this.currentPreset.color,
      points: [{ dispMm: 0, loadKN: 0 }],
      failurePoint: null,
    };

    this.handleWorkerMessage = this.handleWorkerMessage.bind(this);

    this.bindDom();
    const viewport = document.getElementById('viewport');
    this.sceneManager = new SceneManager(viewport);
    this.chart = new LoadDeflectionChart(document.getElementById('pd-chart'));

    this.worker = new Worker(new URL('./worker/femWorker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = this.handleWorkerMessage;
    this.worker.onerror = (e) => {
      this.showFatalError(`Web Worker エラー: ${e.message}`);
    };

    this.updatePresetSpecCard();
    this.updateColorbarLegend();
    this.updateControlLocks();

    const wasmJsUrl = new URL('./wasm/rc_fem.js', window.location.href).href;
    this.setOverlay(true, 'WebAssembly FEMソルバーを読み込み中...');
    this.worker.postMessage({ type: 'load', wasmJsUrl });
  }

  bindDom() {
    const presetGrid = document.getElementById('preset-grid');
    SPECIMEN_PRESETS.forEach((p) => {
      const btn = document.createElement('button');
      btn.className = 'preset-btn';
      btn.innerHTML = `<span class="dot" style="background:${p.color}"></span>${p.shortName}`;
      btn.addEventListener('click', () => this.selectPreset(p));
      presetGrid.appendChild(btn);
      this.presetButtons.push(btn);
    });

    this.specTitle = document.getElementById('spec-title');
    this.specMeta = document.getElementById('spec-meta');
    this.specDesc = document.getElementById('spec-desc');
    this.statusBadge = document.getElementById('status-badge');
    this.readoutLoad = document.getElementById('readout-load');
    this.readoutDisp = document.getElementById('readout-disp');
    this.readoutEvents = document.getElementById('readout-events');
    this.readoutMechanics = document.getElementById('readout-mechanics');
    this.overlayEl = document.getElementById('viewport-overlay');
    this.overlayTextEl = document.getElementById('overlay-text');
    this.colorbarLabel = document.getElementById('colorbar-label');
    this.colorbarMax = document.getElementById('colorbar-max');

    this.btnAutoLoad = document.getElementById('btn-auto-load');
    this.btnStepOnce = document.getElementById('btn-step-once');
    this.btnReset = document.getElementById('btn-reset');
    this.btnClearChart = document.getElementById('btn-clear-chart');
    this.btnExportCsv = document.getElementById('btn-export-csv');
    this.btnContourToggle = document.getElementById('btn-toggle-contour');
    this.btnCrackToggle = document.getElementById('btn-toggle-cracks');

    this.btnAutoLoad.addEventListener('click', () => this.toggleAutoLoad());
    this.btnStepOnce.addEventListener('click', () => this.requestSingleStep());
    this.btnReset.addEventListener('click', () => this.requestReset());
    this.btnClearChart.addEventListener('click', () => this.clearChartHistory());
    this.btnExportCsv.addEventListener('click', () => exportCsv(this.currentPreset, this.stepLogs));

    this.btnContourToggle.addEventListener('click', () => {
      this.showContour = !this.showContour;
      this.sceneManager.setVisualOptions({ showContour: this.showContour });
      this.btnContourToggle.classList.toggle('active', this.showContour);
      this.btnContourToggle.textContent = this.showContour ? 'コンター: ON' : 'コンター: OFF';
    });

    this.btnCrackToggle.addEventListener('click', () => {
      this.showCracks = !this.showCracks;
      this.sceneManager.setVisualOptions({ showCracks: this.showCracks });
      this.btnCrackToggle.classList.toggle('active', this.showCracks);
      this.btnCrackToggle.textContent = this.showCracks ? 'ひび割れ: ON' : 'ひび割れ: OFF';
    });

    const modeEntries = [
      [DisplayFieldMode.Sigma1_Tensile, 'btn-field-s1'],
      [DisplayFieldMode.Sigma3_Compressive, 'btn-field-s3'],
      [DisplayFieldMode.PlasticStrain_PEEQ, 'btn-field-peeq'],
      [DisplayFieldMode.ConcreteDamage_Dt, 'btn-field-dt'],
    ];
    modeEntries.forEach(([mode, id]) => {
      const btn = document.getElementById(id);
      this.fieldButtons.set(mode, btn);
      btn.addEventListener('click', () => this.changeDisplayMode(mode));
    });

    this.sliderAlpha = document.getElementById('slider-alpha');
    this.sliderScale = document.getElementById('slider-scale');
    this.valAlpha = document.getElementById('val-alpha');
    this.valScale = document.getElementById('val-scale');

    this.sliderAlpha.addEventListener('input', () => {
      this.xRayAlpha = parseFloat(this.sliderAlpha.value);
      this.valAlpha.textContent = `${Math.round(this.xRayAlpha * 100)}%`;
      this.sceneManager.setVisualOptions({ xRayAlpha: this.xRayAlpha });
    });

    this.sliderScale.addEventListener('change', () => {
      if (this.isBusy || this.isAutoLoading) return;
      this.deformationScale = parseFloat(this.sliderScale.value);
      this.valScale.textContent = `${this.deformationScale.toFixed(1)}×`;
      this.isBusy = true;
      this.updateControlLocks();
      this.worker.postMessage({ type: 'setDeformationScale', scale: this.deformationScale });
    });
    this.sliderScale.addEventListener('input', () => {
      this.valScale.textContent = `${parseFloat(this.sliderScale.value).toFixed(1)}×`;
    });

    document.querySelectorAll('[data-cam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.cam;
        if (mode === 'xray') {
          this.xRayAlpha = this.xRayAlpha > 0.45 ? 0.28 : 0.85;
          this.sliderAlpha.value = String(this.xRayAlpha);
          this.valAlpha.textContent = `${Math.round(this.xRayAlpha * 100)}%`;
          this.sceneManager.setVisualOptions({ xRayAlpha: this.xRayAlpha });
        } else {
          this.sceneManager.setCameraPreset(mode);
        }
      });
    });

    window.addEventListener('resize', () => this.redrawChart());
  }

  handleWorkerMessage(ev) {
    const data = ev.data;
    if (data.type === 'error') {
      this.isAutoLoading = false;
      this.isPausing = false;
      this.isBusy = false;
      this.showFatalError(data.message);
      this.updateControlLocks();
      return;
    }

    if (data.type === 'loaded') {
      this.initCurrentPresetInWorker();
      return;
    }

    if (data.type === 'presetInitialized') {
      const telemetry = unpackTelemetry(data.telemetry);
      this.lastTelemetry = telemetry;
      this.sceneManager.initMeshes(
        data.concretePositions,
        data.concreteColors,
        data.surfaceIndices,
        data.rebarPositions,
        data.rebarNormals,
        data.rebarColors,
        data.rebarIndices
      );
      this.sceneManager.updateFrame(
        data.concretePositions,
        data.concreteColors,
        data.rebarPositions,
        data.rebarColors,
        data.crackTexData,
        telemetry,
        this.deformationScale
      );
      this.stepIndex = 0;
      this.stepLogs = [this.makeLogRow(0, telemetry)];
      this.currentSeries = {
        label: this.currentPreset.shortName,
        color: this.currentPreset.color,
        points: [{ dispMm: 0, loadKN: 0 }],
        failurePoint: null,
      };
      this.isBusy = false;
      this.setOverlay(false, '');
      this.updateTelemetryUI(telemetry);
      this.redrawChart();
      this.updateControlLocks();
      return;
    }

    if (data.type === 'stepResult') {
      const telemetry = unpackTelemetry(data.telemetry);
      this.lastTelemetry = telemetry;
      this.sceneManager.updateFrame(
        data.concretePositions,
        data.concreteColors,
        data.rebarPositions,
        data.rebarColors,
        data.crackTexData,
        telemetry,
        this.deformationScale
      );

      this.stepIndex++;
      this.stepLogs.push(this.makeLogRow(this.stepIndex, telemetry));
      this.currentSeries.points.push({ dispMm: telemetry.deflectionMm, loadKN: telemetry.loadKN });
      if (telemetry.hasFailurePoint && !this.currentSeries.failurePoint) {
        this.currentSeries.failurePoint = {
          dispMm: telemetry.failurePointDeflectionMm,
          loadKN: telemetry.failurePointLoadKN,
        };
      }

      this.updateTelemetryUI(telemetry);
      this.redrawChart();

      const reachedEnd =
        telemetry.isAnyUltimateFailure ||
        telemetry.targetDispMm >= this.currentPreset.maxDispMm - 1e-4 ||
        data.status < 0;

      if (this.isAutoLoading && !this.isPausing && !reachedEnd) {
        requestAnimationFrame(() => {
          if (this.isAutoLoading && !this.isPausing) {
            this.worker.postMessage({
              type: 'step',
              deltaDispMm: this.currentPreset.defaultStepMm,
              displayMode: this.displayMode,
            });
          } else {
            this.finishBusyState();
          }
        });
      } else {
        this.isAutoLoading = false;
        this.isPausing = false;
        this.finishBusyState();
      }
      return;
    }

    if (data.type === 'resetDone') {
      const telemetry = unpackTelemetry(data.telemetry);
      this.lastTelemetry = telemetry;
      this.sceneManager.updateFrame(
        data.concretePositions,
        data.concreteColors,
        data.rebarPositions,
        data.rebarColors,
        data.crackTexData,
        telemetry,
        this.deformationScale
      );
      this.archiveCurrentCurveIfNonEmpty();
      this.stepIndex = 0;
      this.stepLogs = [this.makeLogRow(0, telemetry)];
      this.currentSeries = {
        label: this.currentPreset.shortName,
        color: this.currentPreset.color,
        points: [{ dispMm: 0, loadKN: 0 }],
        failurePoint: null,
      };
      this.updateTelemetryUI(telemetry);
      this.redrawChart();
      this.finishBusyState();
      return;
    }

    if (data.type === 'displayRefreshed' || data.type === 'scaleUpdated') {
      const telemetry = unpackTelemetry(data.telemetry);
      this.lastTelemetry = telemetry;
      this.sceneManager.updateFrame(
        data.concretePositions,
        data.concreteColors,
        data.rebarPositions,
        data.rebarColors,
        data.crackTexData,
        telemetry,
        this.deformationScale
      );
      this.finishBusyState();
    }
  }

  finishBusyState() {
    this.isBusy = false;
    this.setOverlay(false, '');
    this.updateControlLocks();
  }

  archiveCurrentCurveIfNonEmpty() {
    if (this.currentSeries.points.length > 1) {
      this.historySeries.push({
        label: this.currentSeries.label,
        color: this.currentSeries.color,
        points: [...this.currentSeries.points],
        failurePoint: this.currentSeries.failurePoint ? { ...this.currentSeries.failurePoint } : null,
      });
    }
  }

  selectPreset(preset) {
    if (this.isBusy || this.isAutoLoading || preset.id === this.currentPreset.id) return;
    this.archiveCurrentCurveIfNonEmpty();
    this.currentPreset = preset;
    this.updatePresetSpecCard();
    this.updateColorbarLegend();
    this.initCurrentPresetInWorker();
  }

  initCurrentPresetInWorker() {
    this.isBusy = true;
    this.setOverlay(true, `試験体モデル構築・剛性分解中 (${this.currentPreset.shortName})...`);
    this.updateControlLocks();
    this.worker.postMessage({
      type: 'initPreset',
      presetId: this.currentPreset.id,
      deformationScale: this.deformationScale,
      displayMode: this.displayMode,
    });
  }

  toggleAutoLoad() {
    if (this.isAutoLoading) {
      this.isPausing = true;
      this.updateControlLocks();
      return;
    }
    if (this.isBusy || this.isTerminalState()) return;

    this.isAutoLoading = true;
    this.isPausing = false;
    this.isBusy = true;
    this.updateControlLocks();
    this.worker.postMessage({
      type: 'step',
      deltaDispMm: this.currentPreset.defaultStepMm,
      displayMode: this.displayMode,
    });
  }

  requestSingleStep() {
    if (this.isBusy || this.isAutoLoading || this.isTerminalState()) return;
    this.isBusy = true;
    this.updateControlLocks();
    this.worker.postMessage({
      type: 'step',
      deltaDispMm: this.currentPreset.defaultStepMm,
      displayMode: this.displayMode,
    });
  }

  requestReset() {
    if (this.isBusy || this.isAutoLoading) return;
    this.isBusy = true;
    this.setOverlay(true, '試験体状態をリセット中...');
    this.updateControlLocks();
    this.worker.postMessage({ type: 'reset', displayMode: this.displayMode });
  }

  changeDisplayMode(mode) {
    if (this.isBusy || this.isAutoLoading || this.displayMode === mode) return;
    this.displayMode = mode;
    this.updateColorbarLegend();
    this.isBusy = true;
    this.updateControlLocks();
    this.worker.postMessage({ type: 'refreshDisplay', displayMode: mode });
  }

  clearChartHistory() {
    this.historySeries = [];
    this.redrawChart();
  }

  isTerminalState() {
    if (!this.lastTelemetry) return false;
    return (
      this.lastTelemetry.isAnyUltimateFailure ||
      this.lastTelemetry.targetDispMm >= this.currentPreset.maxDispMm - 1e-4
    );
  }

  updateControlLocks() {
    const terminal = this.isTerminalState();
    const locked = this.isBusy || this.isAutoLoading;

    this.presetButtons.forEach((btn, idx) => {
      btn.classList.toggle('active', SPECIMEN_PRESETS[idx].id === this.currentPreset.id);
      btn.disabled = locked;
    });

    if (this.isAutoLoading) {
      this.btnAutoLoad.textContent = this.isPausing ? '⏳ 停止待機中...' : '⏸ 一時停止';
      this.btnAutoLoad.classList.add('running');
      this.btnAutoLoad.disabled = this.isPausing;
    } else {
      this.btnAutoLoad.textContent = '▶ 自動載荷';
      this.btnAutoLoad.classList.remove('running');
      this.btnAutoLoad.disabled = this.isBusy || terminal;
    }

    this.btnStepOnce.disabled = locked || terminal;
    this.btnReset.disabled = locked;
    this.sliderScale.disabled = locked;

    this.fieldButtons.forEach((btn, mode) => {
      btn.classList.toggle('active', mode === this.displayMode);
      btn.disabled = locked;
    });
  }

  updatePresetSpecCard() {
    const p = this.currentPreset;
    this.specTitle.textContent = p.title;
    this.specMeta.innerHTML =
      `<div><b>寸法:</b> ${p.dimensions}</div>` +
      `<div><b>コンクリート:</b> ${p.concreteSpec}</div>` +
      `<div><b>主筋:</b> ${p.rebarSpec} / <b>あばら筋:</b> ${p.stirrupSpec}</div>`;
    this.specDesc.textContent = p.description;
  }

  updateColorbarLegend() {
    const p = this.currentPreset;
    if (this.displayMode === DisplayFieldMode.Sigma1_Tensile) {
      this.colorbarLabel.textContent = '最大主応力 σ1（引張）';
      this.colorbarMax.textContent = `${p.ftMPa.toFixed(2)} MPa`;
    } else if (this.displayMode === DisplayFieldMode.Sigma3_Compressive) {
      this.colorbarLabel.textContent = '最小主応力 |σ3|（圧縮）';
      this.colorbarMax.textContent = `${p.fcMPa.toFixed(0)} MPa`;
    } else if (this.displayMode === DisplayFieldMode.PlasticStrain_PEEQ) {
      this.colorbarLabel.textContent = '等価塑性ひずみ PEEQ';
      this.colorbarMax.textContent = '1.2%';
    } else {
      this.colorbarLabel.textContent = '引張ひび割れ損傷度 Dt';
      this.colorbarMax.textContent = '1.00';
    }
  }

  updateTelemetryUI(t) {
    const summary = getStatusSummary(t);
    this.statusBadge.textContent = summary.text;
    this.statusBadge.className = `status-badge tone-${summary.tone}`;

    this.readoutLoad.textContent = `${t.loadKN.toFixed(2)} kN`;
    this.readoutDisp.textContent = `${t.deflectionMm.toFixed(3)} mm`;

    const evChips = [];
    if (t.crackingLoadKN > 0) evChips.push(`<span class="chip amber">Pcr: ${t.crackingLoadKN.toFixed(1)} kN</span>`);
    if (t.yieldLoadKN > 0) evChips.push(`<span class="chip red">Py: ${t.yieldLoadKN.toFixed(1)} kN</span>`);
    if (t.crushingLoadKN > 0) evChips.push(`<span class="chip pink">Pc: ${t.crushingLoadKN.toFixed(1)} kN</span>`);
    if (t.peakLoadKN > 0.1) evChips.push(`<span class="chip blue">Pmax: ${t.peakLoadKN.toFixed(1)} kN</span>`);
    this.readoutEvents.innerHTML = evChips.join('') || '<span class="chip muted">未載荷</span>';

//    this.readoutMechanics.innerHTML =
//      `<span>亀裂線分: <b>${t.dispatchedCrackSegments}</b>本</span>` +
//      `<span>ε<sub>min</sub>: <b>${(t.globalMinPrincipalStrain * 1e6).toFixed(0)} μ</b></span>` +
//      `<span>R<sub>strut</sub>: <b>${t.maxStrutStressRatio.toFixed(2)}</b></span>` +
//      `<span>β<sub>min</sub>: <b>${t.minShearRetentionBeta.toFixed(2)}</b></span>`;
  }

  redrawChart() {
    const t = this.lastTelemetry;
    this.chart.render(this.currentSeries, this.historySeries, {
      pcr: t ? t.crackingLoadKN : -1,
      py: t ? t.yieldLoadKN : -1,
      pc: t ? t.crushingLoadKN : -1,
    });
  }

  makeLogRow(step, t) {
    return {
      step,
      targetDispMm: t.targetDispMm,
      deflectionMm: t.deflectionMm,
      loadKN: t.loadKN,
      status: getStatusSummary(t).text,
      maxStrutR: t.maxStrutStressRatio,
      minBeta: t.minShearRetentionBeta,
      minPrincipalStrain: t.globalMinPrincipalStrain,
      crackSegments: t.dispatchedCrackSegments,
    };
  }

  setOverlay(visible, text) {
    this.overlayEl.classList.toggle('hidden', !visible);
    this.overlayTextEl.textContent = text;
  }

  showFatalError(msg) {
    this.setOverlay(
      true,
      `${msg}\n\n※ Wasmバイナリ未生成の場合は build_wasm.bat C:\\eigen-5.0.0 (または ./build_wasm.sh) を実行して wasm/rc_fem.js & rc_fem.wasm を生成してください。`
    );
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new RcBeamWebApp();
});
