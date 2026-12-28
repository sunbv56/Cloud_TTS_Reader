"""Turn typed decorations (~~, ^v^, =.=) into a pause instead of letting the voice spell them out."""

import re

PAUSE = "…"

_WIDE_CHARS = str.maketrans({"～": "~", "〜": "~", "∼": "~", "＾": "^", "＞": ">", "＜": "<", "＝": "=", "＠": "@"})

_NOT_AFTER_WORD = r"(?<![^\W_])"
_NOT_BEFORE_WORD = r"(?!\.?[^\W_])"

_BRACKET_FACE = r"[(（](?:[^\w()（）.,!?]|[_.,oOvVwWuUTдДωツノヮエ]){2,14}[)）]"

_EMOTICONS = [
    r"¯.{1,8}¯",                                                # ¯\_(ツ)_/¯
    # (^_^) (*^▽^*) (T_T): needs a symbol, so (vv) or (...) stay as they are.
    r"(?=[(（][^()（）]*(?:_|[^\w\s()（）.,!?]))" + _BRACKET_FACE,
    r"\^+[_.,\-▽ωε∇]{0,3}\^+",                                  # ^^ ^_^
    r"\^[oOvVwWuU]\^" + _NOT_BEFORE_WORD,                       # ^v^
    r">[_.\-/oO]{0,5}<",                                        # >_< ><
    r"=[_.\-]+=+|={2,}|=\)+",                                   # =.= == =))
    r"-[_.]+-",                                                 # -_-
    r"~[_.]+~",                                                 # ~_~
    r"@[_.\-]*@+",                                              # @@ @_@
    _NOT_AFTER_WORD + r"(?:T[_.^]+T|[oO]_+[oO]|O\.O|o\.o|0_+0|[QTUO]w[QTUO]|[uo]w[uo]|QAQ|xD+|XDD+|orz)" + _NOT_BEFORE_WORD,
    r"(?<!\d)[:;]-?[DPpvV]+" + _NOT_BEFORE_WORD,                # :D :v
    r"(?<!\S)(?:<3+|:3+)(?=\s*(?:$|[.,!?…\"'”’)]))",            # heart / :3 closing a phrase, not "a <3 b"
]

# A drawn-out "~~", not the "~" of "~5 km" or "5 ~ 10".
_TILDES = r"~{2,}|~(?!\s*\d)|(?<=[^\W\d_])~(?=\s+\d)"

_DECORATION_RE = re.compile(r"\s*(?:" + "|".join([*_EMOTICONS, _TILDES]) + ")")


def soften_decorations(text: str) -> str:
    return _DECORATION_RE.sub(PAUSE, text.translate(_WIDE_CHARS))
