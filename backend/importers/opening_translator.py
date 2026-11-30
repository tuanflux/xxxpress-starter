"""Vietnamese names and families for ECCO openings.

Layer 1 reads backend/data/openings_dict.json by code, then by the Chinese
title. Layer 2 rewrites known phrases, longest first, and splits on 对.
name_cn and ecco_code stay untouched so later crawls still match the row.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Engine

from backend.db import apply_schema, get_engine

DATA_PATH = Path(__file__).resolve().parent.parent / "data" / "openings_dict.json"
_FULLWIDTH = str.maketrans("０１２３４５６７８９", "0123456789")

OPENING_GROUPS = (
    ("Trung pháo", (
        "Thuận pháo",
        "Nghịch pháo",
        "Phản cung mã",
        "Bình phong mã",
        "Bán đồ nghịch pháo",
        "Pháo đầu VS Tam bộ hổ",
        "Pháo đầu VS Đơn đề mã",
        "Pháo đầu VS Quy bối pháo",
        "Pháo đầu VS Điệp pháo",
        "Pháo đầu VS những khai cuộc bất thường",
    )),
    ("Khởi sĩ cục", ()),
    ("Phi tượng cục", ()),
    ("Khởi mã cục", ()),
    ("Tiên nhân chỉ lộ", (
        "Đối tốt để pháo",
        "Đối binh cục",
        "Đối phi tượng",
        "Đối khởi mã",
        "Khác",
    )),
    ("Quá cung pháo", ()),
    ("Sĩ giác pháo", ()),
    ("Kim câu pháo / Liêm pháo", ()),
    ("Khởi pháo khác", ()),
)

# Longer phrases first. Glosses stay lowercase; _polish capitalizes systems.
_PHRASES = (
    ("半途列炮", "bán đồ nghịch pháo"),
    ("后补列炮", "hậu bổ liệt pháo"),
    ("卒底炮飞右象", "tốt để pháo phi hữu tượng"),
    ("卒底炮飞左象", "tốt để pháo phi tả tượng"),
    ("屏风马平炮兑车", "bình phong mã bình pháo đổi xe"),
    ("屏风马左马盘河", "bình phong mã tả mã bàn hà"),
    ("屏风马上士", "bình phong mã thượng sĩ"),
    ("屏风马边卒", "bình phong mã biên tốt"),
    ("右马外盘河", "hữu mã ngoại bàn hà"),
    ("左马盘河", "tả mã bàn hà"),
    ("仙人指路转左中炮", "tiên nhân chỉ lộ chuyển tả trung pháo"),
    ("仙人指路转右中炮", "tiên nhân chỉ lộ chuyển hữu trung pháo"),
    ("转左中炮", "chuyển tả trung pháo"),
    ("转右中炮", "chuyển hữu trung pháo"),
    ("转仕角炮", "chuyển sĩ giác pháo"),
    ("左三步虎", "tả tam bộ hổ"),
    ("右三步虎", "hữu tam bộ hổ"),
    ("三步虎", "tam bộ hổ"),
    ("平炮兑车", "bình pháo đổi xe"),
    ("双炮过河", "song pháo quá hà"),
    ("急进中兵", "cấp tiến trung binh"),
    ("五七炮", "ngũ thất pháo"),
    ("五八炮", "ngũ bát pháo"),
    ("五六炮", "ngũ lục pháo"),
    ("五九炮", "ngũ cửu pháo"),
    ("过河车", "quá hà xe"),
    ("过河炮", "quá hà pháo"),
    ("巡河车", "tuần hà xe"),
    ("巡河炮", "tuần hà pháo"),
    ("左边马", "tả biên mã"),
    ("右边马", "hữu biên mã"),
    ("左正马", "tả chính mã"),
    ("右正马", "hữu chính mã"),
    ("左横车", "tả hoành xe"),
    ("右横车", "hữu hoành xe"),
    ("左直车", "tả trực xe"),
    ("右直车", "hữu trực xe"),
    ("七路马", "thất lộ mã"),
    ("进三兵", "tiến tam binh"),
    ("进七兵", "tiến thất binh"),
    ("进7卒", "tiến thất tốt"),
    ("进七卒", "tiến thất tốt"),
    ("进左马", "tiến tả mã"),
    ("进右马", "tiến hữu mã"),
    ("互进七兵", "hỗ tiến thất binh"),
    ("互进三兵", "hỗ tiến tam binh"),
    ("互进右马", "hỗ tiến hữu mã"),
    ("双头蛇", "song đầu xà"),
    ("两头蛇", "lưỡng đầu xà"),
    ("缓开车", "hoãn khai xe"),
    ("左炮封车", "tả pháo phong xe"),
    ("仙人指路", "tiên nhân chỉ lộ"),
    ("卒底炮", "tốt để pháo"),
    ("兵底炮", "binh để pháo"),
    ("飞相局", "phi tượng cục"),
    ("起马局", "khởi mã cục"),
    ("过宫炮局", "quá cung pháo cục"),
    ("过宫炮", "quá cung pháo"),
    ("士角炮", "sĩ giác pháo"),
    ("仕角炮", "sĩ giác pháo"),
    ("金钩炮", "kim câu pháo"),
    ("上士局", "khởi sĩ cục"),
    ("屏风马", "bình phong mã"),
    ("反宫马", "phản cung mã"),
    ("单提马", "đơn đề mã"),
    ("龟背炮", "quy bối pháo"),
    ("顺炮", "thuận pháo"),
    ("列炮", "nghịch pháo"),
    ("叠炮", "điệp pháo"),
    ("中炮", "trung pháo"),
    ("边马局", "biên mã cục"),
    ("对兵局", "đối binh cục"),
    ("对兵", "đối binh"),
    ("飞相", "phi tượng"),
    ("飞象", "phi tượng"),
    ("飞右象", "phi hữu tượng"),
    ("飞左象", "phi tả tượng"),
    ("起马", "khởi mã"),
    ("横车", "hoành xe"),
    ("边卒", "biên tốt"),
    ("上士", "thượng sĩ"),
    ("进兵", "tiến binh"),
    ("局", "cục"),
    ("对", " đối "),
)

_SYSTEMS = (
    "bán đồ nghịch pháo",
    "tiên nhân chỉ lộ",
    "bình phong mã",
    "kim câu pháo",
    "sĩ giác pháo",
    "quá cung pháo",
    "tốt để pháo",
    "binh để pháo",
    "phản cung mã",
    "khởi mã cục",
    "phi tượng cục",
    "đối binh cục",
    "tam bộ hổ",
    "đơn đề mã",
    "quy bối pháo",
    "ngũ thất pháo",
    "ngũ bát pháo",
    "ngũ lục pháo",
    "ngũ cửu pháo",
    "lưỡng đầu xà",
    "song đầu xà",
    "thuận pháo",
    "nghịch pháo",
    "trung pháo",
    "đối binh",
    "phi tượng",
    "khởi mã",
    "điệp pháo",
)


def _load() -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    by_code: dict[str, dict[str, Any]] = {}
    by_name: dict[str, dict[str, Any]] = {}
    if not DATA_PATH.is_file():
        return by_code, by_name
    payload = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    if not isinstance(payload, list):
        return by_code, by_name
    for entry in payload:
        code = str(entry.get("ecco") or "").strip().upper()
        zh = str(entry.get("zh") or "").strip()
        if code:
            by_code[code] = entry
        if zh and zh not in by_name:
            by_name[zh] = entry
    return by_code, by_name


def _normalize(name: str) -> str:
    return (name or "").translate(_FULLWIDTH).strip()


def _polish(value: str) -> str:
    text_value = re.sub(r"\s+", " ", value).strip()
    for system in _SYSTEMS:
        text_value = re.sub(
            re.escape(system),
            system[:1].upper() + system[1:],
            text_value,
            flags=re.IGNORECASE,
        )
    if text_value:
        text_value = text_value[:1].upper() + text_value[1:]
    return text_value


def _fallback_name(name_cn: str) -> str:
    remaining = _normalize(name_cn)
    parts: list[str] = []
    while remaining:
        matched = ""
        gloss = ""
        for phrase, label in _PHRASES:
            if remaining.startswith(phrase):
                matched = phrase
                gloss = label
                break
        if not matched:
            parts.append(remaining[0])
            remaining = remaining[1:]
            continue
        parts.append(f" {gloss} " if gloss.strip() else gloss)
        remaining = remaining[len(matched):]
    return _polish(" ".join(part.strip() for part in parts if part.strip()))


def classify(code: str, name_cn: str) -> tuple[str, str | None]:
    """Pick the Vietnamese family from the title, then from the ECCO letter."""
    text_value = _normalize(name_cn)
    letter = (code or " ").strip()[:1].upper()
    if "半途列炮" in text_value:
        return "Trung pháo", "Bán đồ nghịch pháo"
    if "屏风马" in text_value:
        return "Trung pháo", "Bình phong mã"
    if "顺炮" in text_value:
        return "Trung pháo", "Thuận pháo"
    if "列炮" in text_value:
        return "Trung pháo", "Nghịch pháo"
    if "反宫马" in text_value:
        return "Trung pháo", "Phản cung mã"
    if "三步虎" in text_value:
        return "Trung pháo", "Pháo đầu VS Tam bộ hổ"
    if "单提马" in text_value:
        return "Trung pháo", "Pháo đầu VS Đơn đề mã"
    if "龟背炮" in text_value:
        return "Trung pháo", "Pháo đầu VS Quy bối pháo"
    if "叠炮" in text_value:
        return "Trung pháo", "Pháo đầu VS Điệp pháo"
    if "仙人指路" in text_value or "两头蛇" in text_value:
        if "卒底炮" in text_value or "兵底炮" in text_value:
            return "Tiên nhân chỉ lộ", "Đối tốt để pháo"
        if "对兵" in text_value:
            return "Tiên nhân chỉ lộ", "Đối binh cục"
        if "飞象" in text_value or "飞相" in text_value:
            return "Tiên nhân chỉ lộ", "Đối phi tượng"
        if "起马" in text_value or "进左马" in text_value or "进右马" in text_value:
            return "Tiên nhân chỉ lộ", "Đối khởi mã"
        return "Tiên nhân chỉ lộ", "Khác"
    if "对兵" in text_value:
        return "Tiên nhân chỉ lộ", "Đối binh cục"
    if "飞相" in text_value or text_value.startswith("飞象"):
        return "Phi tượng cục", None
    if "起马" in text_value or "边马" in text_value:
        return "Khởi mã cục", None
    if "过宫炮" in text_value:
        return "Quá cung pháo", None
    if "士角炮" in text_value or "仕角炮" in text_value:
        return "Sĩ giác pháo", None
    if "金钩炮" in text_value:
        return "Kim câu pháo / Liêm pháo", None
    if "上士" in text_value:
        return "Khởi sĩ cục", None
    if "中炮" in text_value or letter == "B":
        return "Trung pháo", "Pháo đầu VS những khai cuộc bất thường"
    if letter == "C":
        return "Trung pháo", "Bình phong mã"
    if letter == "D":
        return "Trung pháo", "Thuận pháo"
    if letter == "E":
        return "Tiên nhân chỉ lộ", "Khác"
    return "Khởi pháo khác", None


def _from_entry(entry: dict[str, Any], code: str, name_cn: str) -> dict[str, Any]:
    category, sub = classify(code, name_cn or str(entry.get("zh") or ""))
    return {
        "ecco_code": code,
        "name_cn": name_cn,
        "name_vi": str(entry.get("vi") or name_cn).strip(),
        "category": category,
        "sub_category": sub or None,
        "verified": True,
    }


def translate_opening(code: str, name_cn: str | None) -> dict[str, Any]:
    """Resolve one opening. Dictionary hits are verified."""
    cleaned_code = (code or "").strip().upper()
    cleaned_name = (name_cn or "").strip()
    by_code, by_name = _load()
    entry = by_code.get(cleaned_code) or by_name.get(cleaned_name) or by_name.get(_normalize(cleaned_name))
    if entry:
        return _from_entry(entry, cleaned_code, cleaned_name or str(entry.get("zh") or ""))
    category, sub = classify(cleaned_code, cleaned_name)
    name_vi = _fallback_name(cleaned_name) if cleaned_name else cleaned_code
    return {
        "ecco_code": cleaned_code,
        "name_cn": cleaned_name,
        "name_vi": name_vi or cleaned_name,
        "category": category,
        "sub_category": sub,
        "verified": False,
    }


def sync_openings(engine: Engine) -> list[dict[str, str]]:
    """Fill Vietnamese opening fields. Chinese titles and ECCO codes stay."""
    apply_schema(engine)
    report: list[dict[str, str]] = []
    with engine.begin() as conn:
        rows = conn.execute(
            text("SELECT id, ecco_code, name_cn FROM openings ORDER BY ecco_code, id")
        ).mappings().all()
        for row in rows:
            code = str(row["ecco_code"] or "")
            name_cn = str(row["name_cn"] or "")
            info = translate_opening(code, name_cn)
            conn.execute(
                text(
                    """
                    UPDATE openings
                    SET name_vi = :name_vi,
                        category = :category,
                        sub_category = :sub_category,
                        name_verified = :verified,
                        name_cn = COALESCE(NULLIF(name_cn, ''), :name_cn)
                    WHERE id = :id
                    """
                ),
                {
                    "id": row["id"],
                    "name_vi": info["name_vi"] or name_cn,
                    "category": info["category"],
                    "sub_category": info["sub_category"],
                    "verified": bool(info["verified"]),
                    "name_cn": name_cn,
                },
            )
            report.append(
                {
                    "ecco_code": code,
                    "name_cn": name_cn,
                    "name_vi": info["name_vi"],
                    "category": info["category"] or "",
                    "sub_category": info["sub_category"] or "",
                }
            )
    return report


def main() -> int:
    rows = sync_openings(get_engine())
    print(f"{'ecco':<6} | {'name_cn':<28} | {'tên tiếng Việt':<62} | category")
    for row in rows:
        print(f"{row['ecco_code']:<6} | {row['name_cn']:<28} | {row['name_vi']:<62} | {row['category']}")
    print(f"openings={len(rows)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
