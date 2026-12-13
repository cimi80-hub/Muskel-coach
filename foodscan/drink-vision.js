/* Local visual references for Coca-Cola packaging. A close match is required
 * against the opposite variant and against near matches such as other flavours. */
(function () {
  function redBounds(canvas) {
    const side = 160;
    const crop = document.createElement('canvas');
    crop.width = crop.height = side;
    const scale = side / Math.max(canvas.width, canvas.height);
    const width = canvas.width * scale, height = canvas.height * scale;
    const ctx = crop.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, side, side);
    ctx.drawImage(canvas, (side - width) / 2, (side - height) / 2, width, height);
    const data = ctx.getImageData(0, 0, side, side).data;
    const rows = new Uint16Array(side), columns = new Uint16Array(side);
    let count = 0;
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const i = (y * side + x) * 4;
        if (data[i] >= 85 && data[i] >= data[i + 1] * 1.65 && data[i] >= data[i + 2] * 1.45) {
          rows[y]++;
          columns[x]++;
          count++;
        }
      }
    }
    if (count < side * side * 0.065) return null;
    function edge(histogram, fraction) {
      let total = 0;
      return histogram.findIndex(n => (total += n) >= count * fraction);
    }
    return {side, data, bounds: [edge(columns, 0.015), edge(rows, 0.015), edge(columns, 0.985), edge(rows, 0.985)]};
  }

  function colors(canvas) {
    const red = redBounds(canvas);
    if (!red) return null;
    const {side, data, bounds: [left, top, right, bottom]} = red;
    if (right - left < 18 || bottom - top < 24) return null;
    const regions = Array.from({length: 9}, () => [0, 0, 0]);
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const i = (y * side + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const cell = regions[Math.floor(3 * (y - top) / (bottom - top + 1)) * 3 +
          Math.floor(3 * (x - left) / (right - left + 1))];
        const luma = 0.30 * r + 0.59 * g + 0.11 * b;
        cell[0] += Number(luma < 58 && Math.max(r, g, b) < 1.45 * (Math.min(r, g, b) + 10));
        cell[1] += Number(luma > 150 && Math.max(r, g, b) - Math.min(r, g, b) < 42);
        cell[2]++;
      }
    }
    return regions.flatMap(([dark, pale, total]) => [dark / total, pale / total]);
  }

  const decode = value => Int8Array.from(atob(value), char => char.charCodeAt(0));
  function cosine(a, b) {
    let dot = 0, aa = 0, bb = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      aa += a[i] * a[i];
      bb += b[i] * b[i];
    }
    return dot / (Math.sqrt(aa * bb) || 1);
  }
  let references;
  function load() {
    if (!references) {
      references = fetch('foodscan/drink-reference.json').then(response => {
        if (!response.ok) throw new Error('Getränke-Referenzen nicht verfügbar');
        return response.json();
      }).then(json => json.references.map(reference => ({...reference, vector: decode(reference.vector)})))
        .catch(() => { references = null; return []; });
    }
    return references;
  }

  async function match(canvas, embedding) {
    if (!embedding?.length) return null;
    const palette = colors(canvas);
    const ranked = (await load()).filter(reference => reference.vector.length === embedding.length)
      .map(reference => {
        const similarity = cosine(embedding, reference.vector);
        const comparableColors = palette && reference.colors;
        const difference = comparableColors
          ? palette.reduce((sum, value, i) => sum + Math.abs(value - reference.colors[i]), 0) / palette.length
          : Boolean(palette) === Boolean(reference.colors) ? 0 : 0.045;
        return {...reference, similarity, score: similarity - 0.55 * difference};
      }).sort((a, b) => b.score - a.score);
    const best = ranked[0];
    if (!best || best.variant === 'other' || best.similarity < 0.91) return null;
    const rival = ranked.find(reference => reference.variant !== best.variant);
    const gap = rival ? best.score - rival.score : 0;
    const threshold = palette && best.colors ? 0.018 : 0.028;
    let variant = gap >= threshold ? best.variant : null;
    if (best.layout === 'wave-can') {
      // Similar red Coca-Cola cans share almost all their artwork. Require the
      // distinct edge ribbon to be visible before deciding between the two.
      const peer = ranked.find(reference => reference.layout === best.layout && reference.variant !== best.variant);
      variant = null;
      if (palette && peer?.similarity >= 0.90) {
        const edgeDark = (palette[4] + palette[10] + palette[16]) / 3;
        const otherDark = (palette[0] + palette[2] + palette[6] + palette[8] + palette[12] + palette[14]) / 6;
        const edgeWhite = (palette[5] + palette[17]) / 2;
        if (edgeDark >= 0.055 && edgeDark - otherDark >= 0.045) variant = 'zero';
        if (best.variant === 'regular' && gap >= threshold && edgeDark <= 0.012 && edgeWhite >= 0.13) variant = 'regular';
      }
    }
    return {name: 'Coca-Cola', family: 'cola', variant};
  }

  window.FoodScanDrinkVision = { match };
})();
