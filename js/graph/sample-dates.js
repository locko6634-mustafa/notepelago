// Dates in the sample notes are relative, so they never go stale.
/** Replaces every {{day±N}} with the local date N days from today, as YYYY-MM-DD. */
export function fillDates(text, today = new Date()) {
  return text.replace(/\{\{day([+-]\d+)\}\}/g, (_, offset) => {
    // noon: a daylight saving change cannot push the result into a neighbouring day
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + Number(offset), 12);
    return [String(d.getFullYear()).padStart(4, '0'), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  });
}
