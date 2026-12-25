export function getStatusSummary(t) {
  if (t.isPlainBrittleFailed) return { text: '無筋引張脆性破断（終局停止）', tone: 'danger' };
  if (t.isRebarRuptured) return { text: '鉄筋破断・崩壊（終局停止）', tone: 'magenta' };
  if (t.isUltimateCrushed) return { text: '曲げ圧壊・終局崩壊（終局停止）', tone: 'magenta' };
  if (t.isShearFailed) return { text: 'せん断脆性破壊・耐力急落（終局停止）', tone: 'danger' };
  if (t.isConcreteCrushed) return { text: 'かぶり圧壊進行中（ポストピーク）', tone: 'pink' };
  if (t.isStirrupYielded && !t.isMainRebarYielded) return { text: 'あばら筋降伏（せん断流動中）', tone: 'warn' };
  if (t.isMainRebarYielded) return { text: '引張主筋降伏（曲げ靭性変形中）', tone: 'warn' };
  if (t.isCracked) return { text: 'ひび割れ発生・進展中', tone: 'amber' };
  return { text: '未ひび割れ弾性域', tone: 'ok' };
}

export function exportCsv(preset, rows) {
  const header = [
    'Step',
    'LoadingDisp_mm',
    'MidspanDeflection_mm',
    'TotalLoad_kN',
    'Status',
    // 'MaxStrutRatio_R',
    // 'MinShearRetention_beta',
    'MinCompStrain_eps3',
    // 'CrackSegments',
  ];

  const lines = [
    `# Specimen: ${preset.title}`,
    `# Dimensions: ${preset.dimensions}`,
    `# Concrete: ${preset.concreteSpec} / Rebar: ${preset.rebarSpec} / Stirrup: ${preset.stirrupSpec}`,
    header.join(','),
    ...rows.map((r) =>
      [
        r.step,
        r.targetDispMm.toFixed(3),
        r.deflectionMm.toFixed(4),
        r.loadKN.toFixed(4),
        `"${r.status}"`,
        // r.maxStrutR.toFixed(4),
        // r.minBeta.toFixed(4),
        r.minPrincipalStrain.toFixed(6),
        // r.crackSegments,
      ].join(',')
    ),
  ];

  const bom = '\uFEFF';
  const blob = new Blob([bom + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `rc_beam_preset${preset.id}_${preset.shortName}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}