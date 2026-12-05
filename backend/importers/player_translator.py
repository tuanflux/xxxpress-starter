"""Turn a Chinese player name into Vietnamese, pinyin, and nicknames.

Layer 1 reads backend/data/kythu.json. Layer 2 spells unknown names from a
character table, with polyphonic surnames on the first character. The Chinese
form stays in players.aliases so later crawls still find the same row.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Engine

from backend.db import apply_schema, get_engine

DATA_PATH = Path(__file__).resolve().parent.parent / "data" / "kythu.json"
CHARACTER_READINGS_PATH = DATA_PATH.with_name("player_character_readings.json")
_CJK = re.compile(r"[\u3400-\u9fff]")

# Surnames whose reading is not the everyday one.
_SURNAME_VI = {
    "任": "Nhậm",
    "单": "Thiện",
    "仇": "Cừu",
    "查": "Tra",
    "区": "Âu",
    "乐": "Nhạc",
    "解": "Giải",
    "朴": "Phác",
    "盖": "Cái",
    "翟": "Trạch",
    "覃": "Đàm",
}
_SURNAME_PY = {
    "任": "ren",
    "单": "shan",
    "仇": "qiu",
    "查": "zha",
    "区": "ou",
    "乐": "yue",
    "解": "xie",
    "朴": "piao",
    "盖": "ge",
    "翟": "zhai",
    "覃": "qin",
}

# Everyday Hán-Việt and toneless pinyin for name characters the dictionary may miss.
_CHAR_VI = {
    "王": "Vương", "李": "Lý", "张": "Trương", "刘": "Lưu", "陈": "Trần", "杨": "Dương",
    "赵": "Triệu", "黄": "Hoàng", "周": "Chu", "吴": "Ngô", "徐": "Từ", "孙": "Tôn",
    "胡": "Hồ", "朱": "Chu", "高": "Cao", "林": "Lâm", "何": "Hà", "郭": "Quách",
    "马": "Mã", "罗": "La", "梁": "Lương", "宋": "Tống", "郑": "Trịnh", "谢": "Tạ",
    "韩": "Hàn", "唐": "Đường", "冯": "Phùng", "于": "Vu", "董": "Đổng", "萧": "Tiêu",
    "程": "Trình", "曹": "Tào", "袁": "Viên", "邓": "Đặng", "许": "Hứa", "傅": "Phó",
    "沈": "Thẩm", "曾": "Tăng", "彭": "Bành", "吕": "Lữ", "苏": "Tô", "卢": "Lư",
    "蒋": "Tưởng", "蔡": "Thái", "贾": "Giả", "丁": "Đinh", "魏": "Ngụy", "薛": "Tiết",
    "叶": "Diệp", "阎": "Diêm", "余": "Dư", "潘": "Phan", "杜": "Đỗ", "戴": "Đái",
    "夏": "Hạ", "钟": "Chung", "汪": "Uông", "田": "Điền", "任": "Nhậm", "姜": "Khương",
    "范": "Phạm", "方": "Phương", "石": "Thạch", "姚": "Diêu", "谭": "Đàm", "廖": "Liêu",
    "邹": "Trâu", "熊": "Hùng", "金": "Kim", "陆": "Lục", "郝": "Hác", "孔": "Khổng",
    "白": "Bạch", "崔": "Thôi", "康": "Khang", "毛": "Mao", "邱": "Khâu", "秦": "Tần",
    "江": "Giang", "史": "Sử", "顾": "Cố", "侯": "Hầu", "邵": "Thiệu", "孟": "Mạnh",
    "龙": "Long", "万": "Vạn", "段": "Đoạn", "雷": "Lôi", "钱": "Tiền", "汤": "Thang",
    "尹": "Doãn", "黎": "Lê", "易": "Dịch", "常": "Thường", "武": "Vũ", "乔": "Kiều",
    "贺": "Hạ", "赖": "Lại", "龚": "Cung", "文": "Văn", "庞": "Bàng", "樊": "Phàn",
    "兰": "Lan", "殷": "Ân", "施": "Thi", "陶": "Đào", "洪": "Hồng", "翟": "Trạch",
    "安": "An", "颜": "Nhan", "倪": "Nghê", "严": "Nghiêm", "牛": "Ngưu", "温": "Ôn",
    "芦": "Lư", "季": "Quý", "俞": "Du", "章": "Chương", "鲁": "Lỗ", "葛": "Cát",
    "伍": "Ngũ", "韦": "Vi", "申": "Thân", "尤": "Vưu", "毕": "Tất", "聂": "Nhiếp",
    "丛": "Tùng", "焦": "Tiêu", "向": "Hướng", "柳": "Liễu", "邢": "Hình", "路": "Lộ",
    "岳": "Nhạc", "齐": "Tề", "沿": "Duyên", "梅": "Mai", "莫": "Mạc", "庄": "Trang",
    "辛": "Tân", "管": "Quản", "祝": "Chúc", "左": "Tả", "涂": "Đồ", "谷": "Cốc",
    "祁": "Kỳ", "时": "Thời", "舒": "Thư", "耿": "Cảnh", "牟": "Mưu", "卜": "Bốc",
    "路": "Lộ", "詹": "Chiêm", "关": "Quan", "苗": "Miêu", "凌": "Lăng", "费": "Phí",
    "纪": "Kỷ", "靳": "Cận", "盛": "Thịnh", "童": "Đồng", "欧": "Âu", "甄": "Chân",
    "项": "Hạng", "曲": "Khúc", "成": "Thành", "游": "Du", "阳": "Dương", "裴": "Bùi",
    "席": "Tịch", "卫": "Vệ", "查": "Tra", "屈": "Khuất", "鲍": "Bào", "位": "Vị",
    "覃": "Đàm", "霍": "Hoắc", "翁": "Ông", "隋": "Tùy", "植": "Thực", "甘": "Cam",
    "景": "Cảnh", "薄": "Bạc", "单": "Đơn", "包": "Bao", "柏": "Bách", "宁": "Ninh",
    "柯": "Kha", "阮": "Nguyễn", "桂": "Quế", "闵": "Mẫn", "欧阳": "Âu Dương",
    "司": "Tư", "马": "Mã",
    "毓": "Dục", "男": "Nam", "雯": "Văn", "铱": "Y", "銥": "Y", "幸": "Hạnh", "琳": "Lâm",
    "沁": "Tấm", "郎": "Lang", "祺": "Kỳ", "学": "Học", "潮": "Triều", "昇": "Thăng",
    "升": "Thăng", "辰": "Thần", "昊": "Hạo", "禹": "Vũ", "博": "Bác", "泓": "Hoằng",
    "光": "Quang", "颖": "Dĩnh", "穎": "Dĩnh", "宇": "Vũ", "东": "Đông", "世": "Thế",
    "哲": "Triết", "攀": "Phan", "伟": "Vĩ", "依": "Y", "奕": "Dịch", "霖": "Lâm",
    "羽": "Vũ", "琦": "Kỳ", "子": "Tử", "涵": "Hàm", "思": "Tư", "凡": "Phàm",
    "婷": "Đình", "嘉": "Gia", "君": "Quân", "祯": "Trinh", "禎": "Trinh", "含": "Hàm",
    "莹": "Oánh", "珈": "Gia", "亦": "Diệc", "紫": "Tử", "鑫": "Hâm", "蕾": "Lôi",
    "丽": "Lệ", "媛": "Viện", "靓": "Lượng", "芮": "Nhuế", "棋": "Kỳ", "凤": "Phượng",
    "达": "Đạt", "佑": "Hữu", "广": "Quảng", "少": "Thiếu", "鸿": "Hồng", "京": "Kinh",
    "晖": "Huy", "航": "Hàng", "惠": "Huệ", "城": "Thành", "兰": "Lan", "天": "Thiên",
    "妍": "Nghiên", "淳": "Thuần", "繁": "Phồn", "睿": "Duệ", "岩": "Nham", "磊": "Lỗi",
    "韬": "Thao", "丹": "Đan", "波": "Ba", "宸": "Thần", "富": "Phú", "杰": "Kiệt",
}
_CHAR_PY = {
    "王": "wang", "李": "li", "张": "zhang", "刘": "liu", "陈": "chen", "杨": "yang",
    "赵": "zhao", "黄": "huang", "周": "zhou", "吴": "wu", "徐": "xu", "孙": "sun",
    "胡": "hu", "朱": "zhu", "高": "gao", "林": "lin", "何": "he", "郭": "guo",
    "马": "ma", "罗": "luo", "梁": "liang", "宋": "song", "郑": "zheng", "谢": "xie",
    "韩": "han", "唐": "tang", "冯": "feng", "于": "yu", "董": "dong", "萧": "xiao",
    "程": "cheng", "曹": "cao", "袁": "yuan", "邓": "deng", "许": "xu", "傅": "fu",
    "沈": "shen", "曾": "zeng", "彭": "peng", "吕": "lv", "苏": "su", "卢": "lu",
    "蒋": "jiang", "蔡": "cai", "贾": "jia", "丁": "ding", "魏": "wei", "薛": "xue",
    "叶": "ye", "阎": "yan", "余": "yu", "潘": "pan", "杜": "du", "戴": "dai",
    "夏": "xia", "钟": "zhong", "汪": "wang", "田": "tian", "任": "ren", "姜": "jiang",
    "范": "fan", "方": "fang", "石": "shi", "姚": "yao", "谭": "tan", "廖": "liao",
    "邹": "zou", "熊": "xiong", "金": "jin", "陆": "lu", "郝": "hao", "孔": "kong",
    "白": "bai", "崔": "cui", "康": "kang", "毛": "mao", "邱": "qiu", "秦": "qin",
    "江": "jiang", "史": "shi", "顾": "gu", "侯": "hou", "邵": "shao", "孟": "meng",
    "龙": "long", "万": "wan", "段": "duan", "雷": "lei", "钱": "qian", "汤": "tang",
    "尹": "yin", "黎": "li", "易": "yi", "常": "chang", "武": "wu", "乔": "qiao",
    "贺": "he", "赖": "lai", "龚": "gong", "文": "wen", "庞": "pang", "樊": "fan",
    "兰": "lan", "殷": "yin", "施": "shi", "陶": "tao", "洪": "hong", "安": "an",
    "颜": "yan", "倪": "ni", "严": "yan", "牛": "niu", "温": "wen", "芦": "lu",
    "季": "ji", "俞": "yu", "章": "zhang", "鲁": "lu", "葛": "ge", "伍": "wu",
    "韦": "wei", "申": "shen", "尤": "you", "毕": "bi", "聂": "nie", "丛": "cong",
    "焦": "jiao", "向": "xiang", "柳": "liu", "邢": "xing", "路": "lu", "岳": "yue",
    "齐": "qi", "梅": "mei", "莫": "mo", "庄": "zhuang", "辛": "xin", "管": "guan",
    "祝": "zhu", "左": "zuo", "涂": "tu", "谷": "gu", "祁": "qi", "时": "shi",
    "舒": "shu", "耿": "geng", "牟": "mou", "卜": "bu", "詹": "zhan", "关": "guan",
    "苗": "miao", "凌": "ling", "费": "fei", "纪": "ji", "靳": "jin", "盛": "sheng",
    "童": "tong", "欧": "ou", "甄": "zhen", "项": "xiang", "曲": "qu", "成": "cheng",
    "游": "you", "阳": "yang", "裴": "pei", "席": "xi", "卫": "wei", "屈": "qu",
    "鲍": "bao", "位": "wei", "霍": "huo", "翁": "weng", "隋": "sui", "植": "zhi",
    "甘": "gan", "景": "jing", "薄": "bo", "包": "bao", "柏": "bai", "宁": "ning",
    "柯": "ke", "阮": "ruan", "桂": "gui", "闵": "min", "司": "si",
    "毓": "yu", "男": "nan", "雯": "wen", "铱": "yi", "銥": "yi", "幸": "xing", "琳": "lin",
    "沁": "qin", "郎": "lang", "祺": "qi", "学": "xue", "潮": "chao", "昇": "sheng",
    "升": "sheng", "辰": "chen", "昊": "hao", "禹": "yu", "博": "bo", "泓": "hong",
    "光": "guang", "颖": "ying", "穎": "ying", "宇": "yu", "东": "dong", "世": "shi",
    "哲": "zhe", "攀": "pan", "伟": "wei", "依": "yi", "奕": "yi", "霖": "lin",
    "羽": "yu", "琦": "qi", "子": "zi", "涵": "han", "思": "si", "凡": "fan",
    "婷": "ting", "嘉": "jia", "君": "jun", "祯": "zhen", "禎": "zhen", "含": "han",
    "莹": "ying", "珈": "jia", "亦": "yi", "紫": "zi", "鑫": "xin", "蕾": "lei",
    "丽": "li", "媛": "yuan", "靓": "liang", "芮": "rui", "棋": "qi", "凤": "feng",
    "达": "da", "佑": "you", "广": "guang", "少": "shao", "鸿": "hong", "京": "jing",
    "晖": "hui", "航": "hang", "惠": "hui", "城": "cheng", "天": "tian",
    "妍": "yan", "淳": "chun", "繁": "fan", "睿": "rui", "岩": "yan", "磊": "lei",
    "韬": "tao", "丹": "dan", "波": "bo", "宸": "chen", "富": "fu", "杰": "jie",
}


def _load_character_readings() -> dict[str, dict[str, str]]:
    payload = json.loads(CHARACTER_READINGS_PATH.read_text(encoding="utf-8"))
    readings = payload.get("readings") if isinstance(payload, dict) else None
    if not isinstance(readings, dict):
        raise ValueError(f"{CHARACTER_READINGS_PATH} must contain a readings object")
    normalized: dict[str, dict[str, str]] = {}
    for character, reading in readings.items():
        if (
            not isinstance(character, str)
            or len(character) != 1
            or not isinstance(reading, dict)
            or not isinstance(reading.get("vi"), str)
            or not isinstance(reading.get("pinyin"), str)
        ):
            raise ValueError(f"Invalid character reading entry for {character!r}")
        normalized[character] = {"vi": reading["vi"], "pinyin": reading["pinyin"]}
    return normalized


for _character, _reading in _load_character_readings().items():
    _CHAR_VI[_character] = _reading["vi"]
    _CHAR_PY[_character] = _reading["pinyin"]


def _load_entries() -> list[dict[str, Any]]:
    if not DATA_PATH.is_file():
        return []
    payload = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    return payload if isinstance(payload, list) else []


def _dictionary() -> dict[str, dict[str, Any]]:
    found: dict[str, dict[str, Any]] = {}
    for entry in _load_entries():
        zh = str(entry.get("zh") or "").strip()
        if zh:
            found[zh] = entry
        for alias in entry.get("aliases") or []:
            key = str(alias or "").strip()
            if key:
                found[key] = entry
    return found


def _format_pinyin(syllables: list[str]) -> str:
    if not syllables:
        return ""
    if len(syllables) == 1:
        return syllables[0].capitalize()
    given = "".join(part.capitalize() for part in syllables[1:])
    return f"{syllables[0].capitalize()} {given}"


def _fallback(zh: str) -> dict[str, Any]:
    vi_parts: list[str] = []
    py_parts: list[str] = []
    for index, char in enumerate(zh):
        if index == 0 and char in _SURNAME_VI:
            vi_parts.append(_SURNAME_VI[char])
            py_parts.append(_SURNAME_PY.get(char, char))
            continue
        vi_parts.append(_CHAR_VI.get(char, char))
        py_parts.append(_CHAR_PY.get(char, char))
    return {
        "zh": zh,
        "name_vi": " ".join(vi_parts),
        "pinyin": _format_pinyin(py_parts),
        "nickname": None,
        "verified": False,
    }


def translate(name: str) -> dict[str, Any]:
    """Resolve one Chinese name. Dictionary hits are verified."""
    zh = (name or "").strip()
    if not zh:
        return {"zh": "", "name_vi": "", "pinyin": "", "nickname": None, "verified": False}
    entry = _dictionary().get(zh)
    if entry:
        nickname = entry.get("nickname")
        if isinstance(nickname, str):
            nickname = nickname.strip() or None
        return {
            "zh": str(entry.get("zh") or zh),
            "name_vi": str(entry.get("vi") or zh).strip(),
            "pinyin": str(entry.get("pinyin") or "").strip(),
            "nickname": nickname,
            "verified": True,
        }
    if _CJK.search(zh):
        return _fallback(zh)
    return {"zh": zh, "name_vi": zh, "pinyin": "", "nickname": None, "verified": False}


def chinese_key(name: str, aliases: Any) -> str:
    """Prefer a stored Chinese alias over a name that was already translated."""
    values = aliases if isinstance(aliases, list) else []
    for alias in values:
        text_value = str(alias or "").strip()
        if _CJK.search(text_value):
            return text_value
    if _CJK.search(name or ""):
        return name.strip()
    return (name or "").strip()


def sync_players(engine: Engine) -> list[dict[str, Any]]:
    """Fill Vietnamese fields for every player. Chinese aliases are kept."""
    apply_schema(engine)
    report: list[dict[str, Any]] = []
    with engine.begin() as conn:
        rows = conn.execute(
            text("SELECT id, name, aliases, name_verified FROM players ORDER BY id")
        ).mappings().all()
        for row in rows:
            if row["name_verified"] is True:
                continue
            zh = chinese_key(str(row["name"] or ""), row["aliases"])
            info = translate(zh)
            aliases = list(row["aliases"]) if isinstance(row["aliases"], list) else []
            if zh and zh not in aliases:
                aliases.append(zh)
            conn.execute(
                text(
                    """
                    UPDATE players
                    SET name = :name,
                        pinyin = :pinyin,
                        nickname = :nickname,
                        name_verified = :verified,
                        aliases = CAST(:aliases AS jsonb)
                    WHERE id = :id
                    """
                ),
                {
                    "id": row["id"],
                    "name": info["name_vi"] or zh,
                    "pinyin": info["pinyin"] or None,
                    "nickname": info["nickname"],
                    "verified": bool(info["verified"]),
                    "aliases": json.dumps(aliases, ensure_ascii=False),
                },
            )
            report.append(
                {
                    "zh": zh,
                    "pinyin": info["pinyin"],
                    "vi": info["name_vi"],
                    "nickname": info["nickname"] or "",
                    "verified": info["verified"],
                }
            )
    return report


def main() -> int:
    rows = sync_players(get_engine())
    print(f"{'chữ Hán':<8} | {'pinyin':<16} | {'tên tiếng Việt':<16} | ngoại hiệu")
    for row in rows:
        print(f"{row['zh']:<8} | {row['pinyin']:<16} | {row['vi']:<16} | {row['nickname']}")
    print(f"synced={len(rows)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
