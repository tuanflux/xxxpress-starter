import unittest

from pydantic import ValidationError

from backend.admin import (
    ScoreSelectedGames,
    _has_saved_game_score,
    _is_early_draw,
    _match_where,
)
from backend.services.game_evaluator import (
    ScoredGameConflict,
    build_pikafish_analysis,
    calculate_game_summary,
    has_saved_score,
    validate_score_selection,
)


class SelectedGameEvaluatorTests(unittest.TestCase):
    def setUp(self):
        self.games = [
            {
                "game_id": 11,
                "title": "Game 11",
                "red_name": "Red",
                "black_name": "Black",
                "ai_analysis": None,
            },
            {
                "game_id": 12,
                "title": "Game 12",
                "red_name": "Red 2",
                "black_name": "Black 2",
                "ai_analysis": None,
            },
        ]

    def test_refuses_entire_selection_when_one_game_already_has_scores(self):
        self.games[1]["ai_analysis"] = {"red_scores": [18, -6]}

        with self.assertRaises(ScoredGameConflict) as raised:
            validate_score_selection([11, 12], self.games)

        self.assertEqual([game["game_id"] for game in raised.exception.games], [12])

    def test_unscored_selection_is_allowed_and_saved_scores_mark_games_scored(self):
        selected = validate_score_selection([11, 12], self.games)
        self.assertEqual([game["game_id"] for game in selected], [11, 12])

        saved = build_pikafish_analysis(
            None,
            [125, -30],
            [
                {"ply": 1, "score_cp": 125, "mate": None, "depth": 10},
                {"ply": 2, "score_cp": -30, "mate": None, "depth": 11},
            ],
            400,
            "2026-12-01T00:00:00+00:00",
        )

        self.assertEqual(saved["red_scores"], [125, -30])
        self.assertTrue(has_saved_score(saved))
        self.assertTrue(_has_saved_game_score(saved))
        self.assertEqual(saved["pikafish"]["eval_curve"][-1]["score_cp"], -30)
        self.assertIn("r_t", saved["score"])
        self.assertIn("b_t", saved["score"])

    def test_recently_scored_filter_can_target_exact_game_ids(self):
        where, params = _match_where(game_ids=[11, 12, 11])

        self.assertIn("g.id=ANY(:game_ids)", where)
        self.assertEqual(params["game_ids"], [11, 12])

    def test_exclude_short_draws_only_hides_draws_under_40_plies(self):
        where, params = _match_where(exclude_short_draws=True)

        self.assertIn("NOT (g.result='draw' AND COALESCE(g.total_main_moves,0)<40)", where)
        self.assertEqual(params, {})
        self.assertTrue(_is_early_draw("draw", 39))
        self.assertFalse(_is_early_draw("draw", 40))
        self.assertFalse(_is_early_draw("red_win", 39))
        self.assertFalse(_is_early_draw("black_win", 39))

    def test_short_draw_filter_is_omitted_when_disabled(self):
        where, _ = _match_where(exclude_short_draws=False)

        self.assertNotIn("g.total_main_moves,0)<40", where)

    def test_quiet_balanced_game_has_high_accuracy_and_low_metrics(self):
        summary = calculate_game_summary([5, 6, 6, 5, 4, 4])

        self.assertEqual(summary["score"]["r_o"], "10.0")
        self.assertEqual(summary["score"]["b_o"], "10.0")
        self.assertEqual(summary["score"]["r_m"], "0.0")
        self.assertEqual(summary["score"]["r_t"], "10.0")
        self.assertLess(summary["excitement"], 1.0)
        self.assertLess(summary["volatility"], 5.0)

    def test_volatile_game_and_multiple_lead_changes_raise_metrics(self):
        summary = calculate_game_summary([-300, 400, -450, 500, -600, 300, -200, 550])

        self.assertGreater(summary["excitement"], 10.0)
        self.assertGreater(summary["volatility"], 500.0)
        self.assertLess(float(summary["score"]["r_t"]), 10.0)
        self.assertLess(float(summary["score"]["b_t"]), 10.0)

    def test_summary_clamps_mate_scores_and_handles_short_games(self):
        summary = calculate_game_summary([-10000, 10000])

        self.assertEqual(summary["score"]["r_o"], "0.8")
        self.assertEqual(summary["score"]["b_o"], "0.8")
        self.assertEqual(summary["score"]["r_m"], "0.0")
        self.assertEqual(summary["score"]["r_e"], "0.0")

    def test_scoring_movetime_accepts_all_requested_values_and_rejects_out_of_range(self):
        for movetime_ms in (150, 400, 800, 1000, 1500):
            with self.subTest(movetime_ms=movetime_ms):
                payload = ScoreSelectedGames(game_ids=[11], movetime_ms=movetime_ms)
                self.assertEqual(payload.movetime_ms, movetime_ms)

        for movetime_ms in (149, 1501):
            with self.subTest(movetime_ms=movetime_ms):
                with self.assertRaises(ValidationError):
                    ScoreSelectedGames(game_ids=[11], movetime_ms=movetime_ms)


if __name__ == "__main__":
    unittest.main()
