/** A direction can be on screen even when its probability is unknown. */
function hasProbability(shown) {
  const p = shown?.pLeft;
  return Number.isFinite(p) && p >= 0 && p <= 1;
}

export function roundShown(shown) {
  if (!hasProbability(shown)) return shown;
  const left = shown.prediction === 'left';
  const probability = left ? shown.pLeft : 1 - shown.pLeft;
  const rounded = Math.round(probability * 20) / 20;
  return { ...shown, pLeft: left ? rounded : 1 - rounded };
}

export function summarizeReadings(observations) {
  const bins = Array.from({ length: 5 }, () => ({ correct: 0, confidence: 0 }));
  let shownCount = 0, correct = 0, quantified = 0, highConfidence = 0, highConfidenceWrong = 0;
  let brierSum = 0, logLossSum = 0;
  for (const { label, shown } of observations) {
    if (!shown) continue;
    const isCorrect = shown.prediction === label;
    shownCount++;
    if (isCorrect) correct++;
    if (!hasProbability(shown)) continue;
    quantified++;
    const p = shown.pLeft;
    const target = label === 'left' ? 1 : 0;
    brierSum += (p - target) ** 2;
    const probabilityOfLabel = target ? p : 1 - p;
    logLossSum -= Math.log(Math.max(.0001, Math.min(.9999, probabilityOfLabel)));
    const confidence = shown.prediction === 'left' ? p : 1 - p;
    const bin = bins[Math.min(4, Math.floor(confidence * 5))];
    bin.confidence += confidence;
    if (isCorrect) bin.correct++;
    if (confidence >= .8) {
      highConfidence++;
      if (!isCorrect) highConfidenceWrong++;
    }
  }
  const count = observations.length;
  const calibrationError = bins.reduce((total, bin) => total + Math.abs(bin.confidence - bin.correct), 0);
  return { count, shown: shownCount, correct, quantified, accuracy: count ? correct / count : null,
    brier: quantified ? brierSum / quantified : null, logLoss: quantified ? logLossSum / quantified : null,
    ece: quantified ? calibrationError / quantified : null, highConfidence, highConfidenceWrong,
    falseConfidenceRate: highConfidence ? highConfidenceWrong / highConfidence : null };
}
