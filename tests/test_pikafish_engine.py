import asyncio
import unittest
from unittest.mock import patch

from backend.services.pikafish_engine import (
    EngineConfig,
    PikafishEngine,
    _pv_to_sgk,
    _validate_fen,
    normalize_red_score,
    parse_info_line,
)


class PikafishEngineTests(unittest.TestCase):
    def test_parse_cp_score_and_pv_from_uci_info(self):
        parsed = parse_info_line("info depth 18 seldepth 24 multipv 2 score cp 145 nodes 900 pv h2e2 b9c7")

        self.assertEqual(parsed, {
            "depth": 18,
            "multipv": 2,
            "score_cp": 145,
            "mate": None,
            "moves_uci": ["h2e2", "b9c7"],
        })

    def test_parse_mate_score_from_uci_info(self):
        parsed = parse_info_line("info depth 20 multipv 1 score mate -3 pv a0a1")

        self.assertEqual(parsed["mate"], -3)
        self.assertIsNone(parsed["score_cp"])

    def test_scores_are_normalized_to_red_when_black_moves(self):
        self.assertEqual(normalize_red_score(125, None, "b"), (-125, None))
        self.assertEqual(normalize_red_score(None, -3, "b"), (None, 3))
        self.assertEqual(normalize_red_score(125, None, "w"), (125, None))

    def test_pv_moves_are_converted_to_vietnamese_sgk(self):
        board, _ = _validate_fen("rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w")

        self.assertEqual(_pv_to_sgk(board, ["h2e2"]), ["P2-5"])

    def test_status_and_analysis_are_safe_without_configured_engine(self):
        async def run_checks():
            service = PikafishEngine()
            status = await service.status()
            result = await service.analyze_fen(
                "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w",
            )
            return status, result

        with patch.object(EngineConfig, "from_env", return_value=EngineConfig("", "")):
            status, result = asyncio.run(run_checks())

        self.assertEqual(status["engine_status"], "unconfigured")
        self.assertEqual(result["engine_status"], "unconfigured")
        self.assertIn("PIKAFISH_PATH", result["message"])
        self.assertEqual(result["pv_lines"], [])


if __name__ == "__main__":
    unittest.main()
