from app.core.security import _validate_text_size


def test_validate_text_size():
    valid = _validate_text_size("Xin chào thế giới")
    assert valid is None

    empty = _validate_text_size("")
    assert empty is not None
    assert empty.status_code == 400

    huge_text = "a" * 6000
    too_large = _validate_text_size(huge_text)
    assert too_large is not None
    assert too_large.status_code == 413
