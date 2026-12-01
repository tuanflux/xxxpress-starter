import unittest

from backend.admin import merge_chapter_game_ids


class LibraryChapterMergeTests(unittest.TestCase):
    def test_merge_appends_source_games_without_duplicates_and_keeps_order(self):
        self.assertEqual(
            merge_chapter_game_ids([8, 9, 8, 10], [3, 9]),
            [8, 10],
        )

    def test_empty_source_is_a_valid_noop(self):
        self.assertEqual(merge_chapter_game_ids([], [3, 4]), [])


if __name__ == "__main__":
    unittest.main()
