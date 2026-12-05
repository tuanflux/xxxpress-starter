(() => {
  "use strict";

  const THRESHOLDS = Object.freeze({
    blunderLoss: 180,
    opportunityGain: 160,
    excellentAdvantage: 160,
    excellentLoss: 40,
    goodAdvantage: 100,
    goodLoss: 100,
    returnedAdvantage: 90,
    returnedLoss: 110,
    mateSentinel: 10000,
  });

  function curvePointAt(analysis, ply) {
    const curve = analysis?.eval_curve;
    if (!Array.isArray(curve)) return null;
    return curve.find((point) => Number(point?.ply) === ply) || curve[ply - 1] || null;
  }

  function scoreAt(analysis, ply) {
    const scores = analysis?.red_scores;
    if (!Array.isArray(scores) || ply < 1) return null;
    const raw = scores[ply - 1];
    if (raw === null || raw === undefined || raw === "") return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || Math.abs(value) >= THRESHOLDS.mateSentinel) return null;
    if (curvePointAt(analysis, ply)?.mate != null) return null;
    return value;
  }

  function classifyMove(analysis, ply) {
    if (!Number.isInteger(ply) || ply < 2) return null;
    const after = scoreAt(analysis, ply);
    const before = scoreAt(analysis, ply - 1);
    if (after === null || before === null) return null;

    const isRed = ply % 2 === 1;
    const side = isRed ? 1 : -1;
    const swing = (after - before) * side;
    const afterForMover = after * side;
    const previousPosition = ply > 2 ? scoreAt(analysis, ply - 1) : null;
    const beforeOpponentMove = ply > 2 ? scoreAt(analysis, ply - 2) : null;
    const opponentOpenedOpportunity = previousPosition !== null
      && beforeOpponentMove !== null
      && (previousPosition - beforeOpponentMove) * side >= THRESHOLDS.opportunityGain;

    if (opponentOpenedOpportunity) {
      const lostAdvantage = -swing;
      if (afterForMover < THRESHOLDS.returnedAdvantage
        || lostAdvantage >= THRESHOLDS.returnedLoss) {
        return {
          kind: "blunder",
          glyph: "?",
          title: "Nhả lại phần lớn lợi thế sau cơ hội vừa mở ra",
        };
      }
      if (afterForMover >= THRESHOLDS.excellentAdvantage
        && lostAdvantage <= THRESHOLDS.excellentLoss) {
        return {
          kind: "excellent",
          glyph: "!!",
          title: "Xuất sắc: tận dụng và duy trì lợi thế rõ rệt",
        };
      }
      if (afterForMover >= THRESHOLDS.goodAdvantage
        && lostAdvantage <= THRESHOLDS.goodLoss) {
        return {
          kind: "good",
          glyph: "!",
          title: "Tốt: giữ được phần lớn lợi thế",
        };
      }
    }

    if (swing <= -THRESHOLDS.blunderLoss) {
      return {
        kind: "blunder",
        glyph: "?",
        title: "Nước tự biếu: đánh giá chuyển biến mạnh theo hướng bất lợi",
      };
    }
    return null;
  }

  function classifyMoves(analysis) {
    const scores = analysis?.red_scores;
    if (!Array.isArray(scores)) return [];
    return scores.map((_, index) => classifyMove(analysis, index + 1));
  }

  window.ChessPressMoveTacticalClassifier = {
    thresholds: THRESHOLDS,
    classifyMove,
    classifyMoves,
  };
})();
