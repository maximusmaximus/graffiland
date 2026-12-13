/**
 * Renders a shareable 1200×630 PNG completion stamp card for Block Collector (PDF 02)
 * using HTML5 Canvas — zero external image fetches, works cleanly offline and in demos.
 */
export function downloadBlockCollectorStampCardPng({
  landName = 'Farmers Market Land',
  stamps = [],
  badgeLabel = 'Block Collector',
  modeLabel = 'LIVE DEMO · spray.land/play/block-collector'
}) {
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 630;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  // Deep amber-obsidian radial backdrop
  const bg = ctx.createLinearGradient(0, 0, 1200, 630);
  bg.addColorStop(0, '#0a0c16');
  bg.addColorStop(0.55, '#24190c');
  bg.addColorStop(1, '#362209');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1200, 630);

  // Subtle decorative grid
  ctx.strokeStyle = 'rgba(255, 209, 102, 0.08)';
  ctx.lineWidth = 1;
  for (let x = 40; x < 1200; x += 60) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 630);
    ctx.stroke();
  }
  for (let y = 40; y < 630; y += 60) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(1200, y);
    ctx.stroke();
  }

  // Outer gilded card frame
  ctx.strokeStyle = 'rgba(255, 209, 102, 0.55)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(42, 42, 1116, 546, 28);
  ctx.stroke();

  // Header kicker
  ctx.fillStyle = '#ffd166';
  ctx.font = '700 20px Inter, system-ui, -apple-system, sans-serif';
  ctx.fillText(`SPRAY.LAND  ·  ${modeLabel}`, 86, 108);

  // Badge headline
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 56px Inter, system-ui, -apple-system, sans-serif';
  ctx.fillText(`🏅 ${badgeLabel}`, 86, 186);

  ctx.fillStyle = '#fde68a';
  ctx.font = '500 26px Inter, system-ui, -apple-system, sans-serif';
  ctx.fillText(`${landName}  ·  ${stamps.length}/${stamps.length} Face Stamps Collected`, 86, 234);

  // Stamp slots row (up to 6 drawn nicely)
  const shown = stamps.slice(0, 6);
  const gap = 22;
  const totalW = 1028;
  const slotW = Math.min(310, Math.floor((totalW - gap * Math.max(0, shown.length - 1)) / Math.max(1, shown.length)));
  shown.forEach((st, idx) => {
    const sx = 86 + idx * (slotW + gap);
    const sy = 290;
    const sh = 190;
    ctx.fillStyle = 'rgba(255, 209, 102, 0.14)';
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(sx, sy, slotW, sh, 18);
    ctx.stroke();
    ctx.fill();

    ctx.fillStyle = '#ffd166';
    ctx.font = '800 44px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('✓', sx + slotW / 2, sy + 78);

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 20px Inter, system-ui, sans-serif';
    ctx.fillText(String(st.shortLabel || st.label || `Stamp ${idx + 1}`).slice(0, 18), sx + slotW / 2, sy + 124);

    ctx.fillStyle = '#fcd34d';
    ctx.font = '600 15px Inter, system-ui, sans-serif';
    ctx.fillText(`${String(st.face || 'surface').toUpperCase()} FACE`, sx + slotW / 2, sy + 154);
  });
  ctx.textAlign = 'left';

  // Footer
  ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
  ctx.font = '500 18px Inter, system-ui, sans-serif';
  ctx.fillText(`Completed ${new Date().toISOString().slice(0, 10)} · Collect & deploy spatial activities at spray.land/play`, 86, 542);

  const link = document.createElement('a');
  link.download = `sprayland-block-collector-card.png`;
  link.href = canvas.toDataURL('image/png');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  return true;
}
