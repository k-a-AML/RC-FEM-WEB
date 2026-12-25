export class LoadDeflectionChart {
  constructor(canvas) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D context unavailable');
    this.ctx = ctx;
  }

  render(current, history, markers) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = this.canvas.clientWidth || 340;
    const cssH = this.canvas.clientHeight || 220;

    if (this.canvas.width !== Math.round(cssW * dpr) || this.canvas.height !== Math.round(cssH * dpr)) {
      this.canvas.width = Math.round(cssW * dpr);
      this.canvas.height = Math.round(cssH * dpr);
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = '#0b1018';
    ctx.fillRect(0, 0, cssW, cssH);

    // 凡例項目（同名ラベルの重複を除き全試験体を表示、2行必要なら上余白を自動確保）
    const seenLabels = new Set();
    const legendItems = [];
    for (const s of [...history, current]) {
      if (s.points.length === 0 || seenLabels.has(s.label)) continue;
      seenLabels.add(s.label);
      legendItems.push(s);
    }

    const mL = 44;
    const mR = 14;
    const mT = legendItems.length > 3 ? 34 : 22;
    const mB = 34;
    const plotW = Math.max(40, cssW - mL - mR);
    const plotH = Math.max(40, cssH - mT - mB);

    let maxDisp = 3.0;
    let maxLoad = 25.0;
    const allSeries = [...history, current];
    for (const s of allSeries) {
      for (const p of s.points) {
        if (p.dispMm > maxDisp) maxDisp = p.dispMm;
        if (p.loadKN > maxLoad) maxLoad = p.loadKN;
      }
    }
    maxDisp = Math.max(2.0, Math.ceil(maxDisp * 1.18));
    maxLoad = Math.max(20.0, Math.ceil((maxLoad * 1.18) / 10) * 10);

    const toX = (d) => mL + (Math.max(0, d) / maxDisp) * plotW;
    const toY = (p) => mT + plotH - (Math.max(0, p) / maxLoad) * plotH;

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    const divs = 4;
    for (let i = 0; i <= divs; i++) {
      const t = i / divs;
      const gx = mL + t * plotW;
      const gy = mT + plotH - t * plotH;
      ctx.beginPath();
      ctx.moveTo(gx, mT);
      ctx.lineTo(gx, mT + plotH);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(mL, gy);
      ctx.lineTo(mL + plotW, gy);
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
    ctx.strokeRect(mL, mT, plotW, plotH);

    const drawHMarker = (val, label, color, alignRight) => {
      if (val <= 0 || val > maxLoad) return;
      const y = toY(val);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(mL, y);
      ctx.lineTo(mL + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = alignRight ? 'right' : 'left';
      ctx.fillText(`${label}=${val.toFixed(1)}kN`, alignRight ? mL + plotW - 4 : mL + 4, y - 3);
      ctx.restore();
    };
    drawHMarker(markers.pcr, 'Pcr', '#fbbf24', false);
    drawHMarker(markers.py, 'Py', '#f87171', false);
    drawHMarker(markers.pc, 'Pc', '#f472b6', true);

    for (const s of history) {
      this.drawSeries(ctx, s, toX, toY, true);
    }
    this.drawSeries(ctx, current, toX, toY, false);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${maxLoad.toFixed(0)}`, mL - 5, mT + 8);
    ctx.fillText(`${(maxLoad * 0.5).toFixed(0)}`, mL - 5, mT + plotH * 0.5 + 3);
    ctx.fillText('0', mL - 5, mT + plotH + 3);

    ctx.textAlign = 'left';
    ctx.fillText('P [kN]', 6, 13);
    ctx.fillText('0', mL, mT + plotH + 14);
    ctx.textAlign = 'center';
    ctx.fillText('中央たわみ δ [mm]', mL + plotW * 0.5, mT + plotH + 26);
    ctx.textAlign = 'right';
    ctx.fillText(`${maxDisp.toFixed(1)}`, mL + plotW, mT + plotH + 14);

    let lx = mL + 4;
    let ly = 12;
    ctx.textAlign = 'left';
    ctx.font = '10px system-ui, sans-serif';
    for (const item of legendItems) {
      const itemW = ctx.measureText(item.label).width + 20;
      if (lx + itemW > cssW - mR && lx > mL + 4) {
        lx = mL + 4;
        ly += 13;
      }
      ctx.fillStyle = item.color;
      ctx.fillRect(lx, ly - 7, 8, 8);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(item.label, lx + 11, ly);
      lx += itemW;
    }

    ctx.restore();
  }

  drawSeries(ctx, s, toX, toY, isHistory) {
    if (s.points.length === 0) return;

    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.globalAlpha = isHistory ? 0.55 : 1.0;
    ctx.lineWidth = isHistory ? 1.8 : 2.5;
    ctx.lineJoin = 'round';

    ctx.beginPath();
    s.points.forEach((pt, idx) => {
      const x = toX(pt.dispMm);
      const y = toY(pt.loadKN);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    if (s.failurePoint) {
      const fx = toX(s.failurePoint.dispMm);
      const fy = toY(s.failurePoint.loadKN);
      const r = isHistory ? 4.5 : 6;
      ctx.globalAlpha = isHistory ? 0.75 : 1.0;
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = isHistory ? 1.8 : 2.6;
      ctx.beginPath();
      ctx.moveTo(fx - r, fy - r);
      ctx.lineTo(fx + r, fy + r);
      ctx.moveTo(fx - r, fy + r);
      ctx.lineTo(fx + r, fy - r);
      ctx.stroke();
    } else if (!isHistory) {
      const last = s.points[s.points.length - 1];
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.arc(toX(last.dispMm), toY(last.loadKN), 3.6, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }
}
