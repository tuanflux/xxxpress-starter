import unittest
import requests

from backend.crawlers.kydao_crawler import (
    DIRECTORY_URLS,
    RetryExhaustedError,
    parse_list_page,
    parse_player_directory,
    parse_player_label,
    retry_fetch,
)


class KydaoDirectoryParserTests(unittest.TestCase):
    def test_retry_fetch_retries_transient_failures_and_reports_retry_count(self):
        attempts = 0

        def fetch():
            nonlocal attempts
            attempts += 1
            if attempts < 3:
                raise requests.Timeout("temporary timeout")
            return "detail"

        result, retry_count = retry_fetch(fetch, delay=0)

        self.assertEqual(result, "detail")
        self.assertEqual(retry_count, 2)
        self.assertEqual(attempts, 3)

    def test_retry_fetch_exhaustion_preserves_attempt_count(self):
        attempts = 0

        def fetch():
            nonlocal attempts
            attempts += 1
            raise requests.Timeout("still unavailable")

        with self.assertRaises(RetryExhaustedError) as raised:
            retry_fetch(fetch, delay=0)

        self.assertEqual(attempts, 3)
        self.assertEqual(raised.exception.retry_count, 2)

    def test_splits_straight_and_curly_quoted_nicknames(self):
        self.assertEqual(
            parse_player_label('"Âu dương công tử" Lại Lý Huynh'),
            ("Âu dương công tử", "Lại Lý Huynh"),
        )
        self.assertEqual(
            parse_player_label("“Tây độc” Nguyễn Thành Bảo"),
            ("Tây độc", "Nguyễn Thành Bảo"),
        )
        self.assertEqual(parse_player_label("Uông Dương Bắc"), (None, "Uông Dương Bắc"))

    def test_parses_directory_links_nickname_and_game_count(self):
        source = """
        <div class="players-filter">
          <a href="/ky-thu">Việt Nam</a>
          <a href="/ky-thu/ky-vuong">Kỳ vương</a>
          <a href="/ky-thu/tat-ca">Tất cả</a>
        </div>
        <div class="player">
          <div class="name"><a href='/ky-vuong/Lại Lý Huynh/1013'>"&nbsp;<i><strong>Âu dương công tử</strong></i>&nbsp;" Lại Lý Huynh</a></div>
          <div class="result"><a href="/ky-vuong/Lại Lý Huynh/1013">số ván: 658</a></div>
        </div>
        <div class="player">
          <div class="name"><a href="/ky-thu/Uông Dương Bắc/1353">Uông Dương Bắc</a></div>
          <div class="result"><a href="/ky-thu/Uông Dương Bắc/1353">số ván: 313</a></div>
        </div>
        """

        players = parse_player_directory(source)

        self.assertEqual(
            players,
            [
                {
                    "kydao_player_id": "1013",
                    "profile_url": "https://kydao.net/ky-vuong/Lại Lý Huynh/1013",
                    "nickname": "Âu dương công tử",
                    "clean_name": "Lại Lý Huynh",
                    "directory_filter": "vietnam",
                    "games_expected": 658,
                    "country": "Việt Nam",
                },
                {
                    "kydao_player_id": "1353",
                    "profile_url": "https://kydao.net/ky-thu/Uông Dương Bắc/1353",
                    "nickname": None,
                    "clean_name": "Uông Dương Bắc",
                    "directory_filter": "vietnam",
                    "games_expected": 313,
                    "country": "Việt Nam",
                },
            ],
        )

    def test_directory_tab_paths_match_live_site(self):
        self.assertEqual(DIRECTORY_URLS, {
            "vietnam": "/ky-thu",
            "champions": "/ky-thu/ky-vuong",
            "all": "/ky-thu/tat-ca",
        })

    def test_parses_game_listing_from_player_profile_pages(self):
        source = """
        <div class="games"><div class="game">
          <div class="red">Lại Lý Huynh</div>
          <div class="result"><a href="/van-dau/R0RJUjdxVlN6SmM9/Lai-Ly-Huynh">thắng</a></div>
          <div class="black">Như Nhất Thuần</div>
          <div class="event">Giải đấu</div>
        </div></div>
        <div class="pager"><a href="/ky-thu/Lại Lý Huynh/1013?page=2">2</a></div>
        """

        games = parse_list_page(source)

        self.assertEqual(len(games), 1)
        self.assertEqual(games[0]["source_ref"], "R0RJUjdxVlN6SmM9")
        self.assertEqual(games[0]["red_player_raw"], "Lại Lý Huynh")
        self.assertEqual(games[0]["black_player_raw"], "Như Nhất Thuần")
        self.assertEqual(games[0]["event_raw"], "Giải đấu")
        self.assertIn("/van-dau/R0RJUjdxVlN6SmM9/", games[0]["detail_url"])


if __name__ == "__main__":
    unittest.main()
