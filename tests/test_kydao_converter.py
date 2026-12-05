import base64
import unittest

from backend.importers.kydao_converter import (
    build_player_index,
    convert_moves,
    decode_move_list,
    merge_player_aliases,
    normalize_han_name,
    normalize_player_name,
    normalized_game,
    resolve_player_id,
    tokenize_moves,
)
from backend.crawlers.kydao_crawler import parse_detail_page
from backend.importers.xq01_converter import STANDARD_BINIT


SOURCE_REF = "U0lGRm9Nd3JENms9"
INITIAL_FEN = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"
SAMPLE_MOVES = (
    "P2-5M8.7M2.3X9-8X1-2M2.3C3.1C3.1M8.9V3.5X9.1"
    "S4.5X9-6P8-9X2.9M7/8P8-7X1-4X6.8T5-4C9.1"
)


class KydaoConverterTests(unittest.TestCase):
    def test_resolves_all_eight_staged_elephant_and_advisor_ambiguities(self):
        regressions = [
            ("R0RJUjdxVlN6SmM9", "r3kab2/4a4/2n5c/p3N3p/6b2/1r7/P3P3P/4C3R/R8/2BAKAB2", "V7/5", "b"),
            ("UHRJd1lOTXVFOXM9", "1n1akab2/9/4b3c/p3p3p/5n3/6B2/P3P3P/3C2N2/2C1A4/4KAB2", "V3/5", "r"),
            ("MWNIeHFYc2dJRWs9", "4ka3/1c7/2n2a3/p1N6/2bP3C1/9/P7p/4B4/4A4/2BAK4", "S6.5", "b"),
            ("Yzg5c2VEWGpoY1U9", "4ka3/9/2Nc5/7C1/2b3b2/2B6/2p5P/9/2n1A4/2BK1A3", "V7/5", "r"),
            ("RjB6bDdLT0sxZDg9", "2ba1k3/4a4/6n2/5rp1p/2R3b2/pc2P4/n1P4cP/N2AC1N2/2C6/2BAK1B2", "S6.5", "r"),
            ("cmYvdlZ4U0dhMUE9", "4kab2/4a4/4b1c2/p3n3p/3N1n3/6B2/P3P3P/C5N2/9/3AKAB2", "V3/5", "r"),
            ("L2xrMmVEcm1XRU09", "3k1a3/9/4ba2b/P8/7cC/4P4/9/4B4/4A4/2BAK4", "S6.5", "b"),
            ("Q1NhVDVZRmdpczQ9", "2bak4/c8/3ab4/C1R5p/p3N2n1/9/P5r1P/4B4/4A4/4KAB2", "S4/5", "b"),
        ]
        for source_ref, board_fen, notation, side_to_move in regressions:
            with self.subTest(source_ref=source_ref, notation=notation):
                converted = convert_moves(
                    notation,
                    f"{board_fen} {'w' if side_to_move == 'r' else 'b'} - - 0 1",
                    side_to_move,
                )
                self.assertEqual(len(converted["movelist"]), 4)
                self.assertTrue(converted["movelist"].isdigit())

    def test_decodes_embedded_game_id_and_converts_full_sample(self):
        encoded = base64.b64encode(SAMPLE_MOVES.encode("utf-8")).decode("ascii")
        insertion = 126
        before_salt = encoded + (" " * max(0, insertion - len(encoded)))
        injected = before_salt[:insertion] + SOURCE_REF + before_salt[insertion:]

        decoded = decode_move_list(injected, SOURCE_REF, insertion)
        converted = convert_moves(decoded, INITIAL_FEN, "r")

        self.assertEqual(decoded, SAMPLE_MOVES)
        self.assertEqual(converted["total_main_moves"], len(tokenize_moves(SAMPLE_MOVES)))
        self.assertEqual(len(converted["movelist"]), converted["total_main_moves"] * 4)
        self.assertEqual(converted["binit"], STANDARD_BINIT)
        self.assertEqual(converted["movelist"][:12], "774770627967")

    def test_salt_offset_must_point_to_embedded_game_id(self):
        encoded = base64.b64encode(SAMPLE_MOVES.encode("utf-8")).decode("ascii")
        before_salt = encoded + (" " * max(0, 126 - len(encoded)))
        injected = before_salt[:126] + SOURCE_REF + before_salt[126:]

        with self.assertRaisesRegex(ValueError, "at salt_offset"):
            decode_move_list(injected, SOURCE_REF, 125)

    def test_falls_back_to_search_removal_when_offset_is_missing(self):
        encoded = base64.b64encode(SAMPLE_MOVES.encode("utf-8")).decode("ascii")
        insertion = len(encoded) // 2
        injected = encoded[:insertion] + SOURCE_REF + encoded[insertion:]

        self.assertEqual(decode_move_list(injected, SOURCE_REF), SAMPLE_MOVES)

    def test_extracts_source_id_and_salt_offset_from_start_board(self):
        source = (
            f"beginFEN='{INITIAL_FEN}'; startColor='r'; "
            f"strMoveList='{SOURCE_REF}'; StartBoard('{SOURCE_REF}', 126, 0);"
        )

        detail = parse_detail_page(source, SOURCE_REF)

        self.assertEqual(detail["game_id"], SOURCE_REF)
        self.assertEqual(detail["source_ref"], SOURCE_REF)
        self.assertEqual(detail["salt_offset"], 126)

    def test_normalized_game_exposes_player_names_for_database_columns(self):
        source_ref = "source-key"
        move_list = base64.b64encode(b"P2-5").decode("ascii")
        detail = {
            "source_ref": source_ref,
            "salt_offset": len(move_list),
            "strMoveList": move_list + source_ref,
            "beginFEN": INITIAL_FEN,
            "startColor": "r",
            "red_player_raw": "Nguyễn Thành Bảo",
            "black_player_raw": "Lại Lý Huynh",
        }

        game = normalized_game(detail)

        self.assertEqual(game["red_player_raw"], "Nguyễn Thành Bảo")
        self.assertEqual(game["black_player_raw"], "Lại Lý Huynh")
        self.assertNotIn("red_name", game)
        self.assertNotIn("black_name", game)

    def test_accepts_front_and_back_pawn_notation(self):
        fen = "4k4/9/9/9/9/4P4/4P4/9/9/4K4 w - - 0 1"
        front = convert_moves("Ct.1", fen, "r")
        after_front_move = "4k4/9/9/9/4P4/9/4P4/9/9/4K4 w - - 0 1"
        back = convert_moves("Cs.1", after_front_move, "r")

        self.assertEqual(front["movelist"], "4544")
        self.assertEqual(back["movelist"], "4645")

    def test_maps_kydao_horse_and_elephant_fen_symbols(self):
        fen = "rheakaehr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RHEAKAEHR"

        converted = convert_moves("P2-5", fen, "r")

        self.assertEqual(converted["binit"], STANDARD_BINIT)
        self.assertEqual(converted["movelist"], "7747")

    def test_player_alias_lookup_prefers_verified_profile(self):
        index = build_player_index(
            [
                {"id": 92, "name": "Nguyễn Minh Nhật Quang", "aliases": ["阮明日光"], "name_verified": True},
                {"id": 900, "name": "Ruan Mingriguang", "aliases": ["阮明日光"], "name_verified": False},
            ],
            [{"zh": "阮明日光", "vi": "Nguyễn Minh Nhật Quang", "pinyin": "Ruan Mingriguang"}],
        )

        self.assertEqual(normalize_player_name(" NGUYỄN Minh Nhật Quang "), "nguyenminhnhatquang")
        self.assertEqual(resolve_player_id("阮明日光", index), 92)

    def test_player_name_lookup_prefers_unique_exact_name_over_duplicate_aliases(self):
        index = build_player_index(
            [
                {"id": 10, "name": "Player One", "aliases": ["Đảng Phì"], "name_verified": False},
                {"id": 11, "name": "Đảng Phì", "aliases": [], "name_verified": False},
            ]
        )

        self.assertEqual(resolve_player_id("Đảng Phì", index), 11)

    def test_player_alias_lookup_rejects_multiple_unverified_non_exact_matches(self):
        index = build_player_index(
            [
                {"id": 10, "name": "Player One", "aliases": ["Đảng Phì"], "name_verified": False},
                {"id": 11, "name": "Player Two", "aliases": ["Đảng Phì"], "name_verified": False},
            ]
        )

        with self.assertRaisesRegex(ValueError, "matches multiple database players"):
            resolve_player_id("Đảng Phì", index)

    def test_han_name_takes_priority_over_ambiguous_vietnamese_spellings(self):
        index = build_player_index(
            [
                {
                    "id": 1263,
                    "name": "Đảng Phỉ",
                    "pinyin": "Dang Fei",
                    "aliases": ["党斐"],
                    "name_verified": True,
                },
                {
                    "id": 1324,
                    "name": "Đằng Phi",
                    "pinyin": "Teng Fei",
                    "aliases": ["滕飞"],
                    "name_verified": True,
                },
            ],
            [
                {"zh": "党斐", "vi": "Đảng Phỉ", "pinyin": "Dang Fei"},
                {"zh": "滕飞", "vi": "Đằng Phi", "pinyin": "Teng Fei"},
            ],
        )

        self.assertEqual(normalize_han_name("黨斐"), normalize_han_name("党斐"))
        self.assertEqual(resolve_player_id("党斐（Đảng Phì）", index), 1263)
        self.assertEqual(resolve_player_id("黨斐 Đảng Phỉ", index), 1263)
        self.assertEqual(resolve_player_id("滕飞（Đằng Phi）", index), 1324)
        with self.assertRaisesRegex(ValueError, "matches multiple database players"):
            resolve_player_id("Đảng Phì", index)

    def test_han_name_resolution_prefers_a_unique_verified_player(self):
        index = build_player_index(
            [
                {"id": 1263, "name": "Candidate A", "aliases": ["党斐"], "name_verified": True},
                {"id": 9999, "name": "Candidate B", "aliases": ["黨斐"], "name_verified": False},
            ]
        )

        self.assertEqual(resolve_player_id("黨斐", index), 1263)

    def test_han_name_remains_ambiguous_when_multiple_verified_profiles_match(self):
        index = build_player_index(
            [
                {"id": 1263, "name": "Candidate A", "aliases": ["党斐"], "name_verified": True},
                {"id": 9999, "name": "Candidate B", "aliases": ["黨斐"], "name_verified": True},
            ]
        )

        with self.assertRaisesRegex(ValueError, "matches multiple database players"):
            resolve_player_id("党斐", index)

    def test_exact_vietnamese_suffix_can_disambiguate_shared_han_key(self):
        index = build_player_index(
            [
                {"id": 1263, "name": "Đảng Phỉ", "aliases": ["党斐"], "name_verified": True},
                {"id": 1324, "name": "Đằng Phi", "aliases": ["黨斐"], "name_verified": True},
            ]
        )

        self.assertEqual(resolve_player_id("黨斐（Đảng Phỉ）", index), 1263)

    def test_resolved_mixed_han_name_collects_only_the_vietnamese_alias(self):
        aliases = merge_player_aliases(
            ["党斐"],
            "黨斐（Đảng Phì）",
            ("Đảng Phỉ", "Dang Fei"),
        )

        self.assertEqual(aliases, ["党斐", "Đảng Phì"])

    def test_rejects_embedded_id_that_does_not_decode_cleanly(self):
        with self.assertRaisesRegex(ValueError, "not valid Base64"):
            decode_move_list("%%%invalid%%%", SOURCE_REF)


if __name__ == "__main__":
    unittest.main()
