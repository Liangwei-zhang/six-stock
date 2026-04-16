from __future__ import annotations

import threading


class FakeRedis:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._strings: dict[str, str] = {}
        self._hashes: dict[str, dict[str, str]] = {}
        self._lists: dict[str, list[str]] = {}
        self._zsets: dict[str, dict[str, float]] = {}

    def set(self, name: str, value, nx: bool = False):
        with self._lock:
            if nx and name in self._strings:
                return False
            self._strings[name] = self._normalize(value)
            return True

    def get(self, name: str):
        with self._lock:
            return self._strings.get(name)

    def delete(self, *names: str) -> int:
        removed = 0
        with self._lock:
            for name in names:
                deleted = False
                for store in (self._strings, self._hashes, self._lists, self._zsets):
                    if name in store:
                        del store[name]
                        deleted = True
                if deleted:
                    removed += 1
        return removed

    def hset(self, name: str, key=None, value=None, mapping=None) -> int:
        with self._lock:
            values = self._hashes.setdefault(name, {})
            changed = 0
            items = mapping.items() if mapping is not None else [(key, value)]
            for item_key, item_value in items:
                normalized_key = self._normalize(item_key)
                normalized_value = self._normalize(item_value)
                if values.get(normalized_key) != normalized_value:
                    changed += 1
                values[normalized_key] = normalized_value
            return changed

    def hget(self, name: str, key: str):
        with self._lock:
            return self._hashes.get(name, {}).get(key)

    def hgetall(self, name: str):
        with self._lock:
            return dict(self._hashes.get(name, {}))

    def hdel(self, name: str, *keys) -> int:
        removed = 0
        with self._lock:
            values = self._hashes.get(name, {})
            for key in keys:
                normalized_key = self._normalize(key)
                if normalized_key in values:
                    del values[normalized_key]
                    removed += 1
            if not values and name in self._hashes:
                del self._hashes[name]
        return removed

    def hlen(self, name: str) -> int:
        with self._lock:
            return len(self._hashes.get(name, {}))

    def hincrby(self, name: str, key: str, amount: int = 1) -> int:
        with self._lock:
            values = self._hashes.setdefault(name, {})
            updated = int(values.get(key, "0")) + int(amount)
            values[key] = str(updated)
            return updated

    def rpush(self, name: str, *values) -> int:
        with self._lock:
            items = self._lists.setdefault(name, [])
            items.extend(self._normalize(value) for value in values)
            return len(items)

    def lpush(self, name: str, *values) -> int:
        with self._lock:
            items = self._lists.setdefault(name, [])
            for value in values:
                items.insert(0, self._normalize(value))
            return len(items)

    def lpop(self, name: str):
        with self._lock:
            items = self._lists.get(name, [])
            if not items:
                return None
            return items.pop(0)

    def rpoplpush(self, source: str, destination: str):
        with self._lock:
            source_items = self._lists.get(source, [])
            if not source_items:
                return None
            value = source_items.pop()
            destination_items = self._lists.setdefault(destination, [])
            destination_items.insert(0, value)
            return value

    def lrange(self, name: str, start: int, end: int):
        with self._lock:
            return self._slice(self._lists.get(name, []), start, end)

    def llen(self, name: str) -> int:
        with self._lock:
            return len(self._lists.get(name, []))

    def lrem(self, name: str, count: int, value) -> int:
        normalized_value = self._normalize(value)
        with self._lock:
            items = self._lists.get(name, [])
            if not items:
                return 0

            removed = 0
            if count == 0:
                retained = [item for item in items if item != normalized_value]
                removed = len(items) - len(retained)
                self._lists[name] = retained
                return removed

            if count > 0:
                retained: list[str] = []
                for item in items:
                    if item == normalized_value and removed < count:
                        removed += 1
                        continue
                    retained.append(item)
                self._lists[name] = retained
                return removed

            retained_reversed: list[str] = []
            for item in reversed(items):
                if item == normalized_value and removed < abs(count):
                    removed += 1
                    continue
                retained_reversed.append(item)
            retained_reversed.reverse()
            self._lists[name] = retained_reversed
            return removed

    def ltrim(self, name: str, start: int, end: int) -> bool:
        with self._lock:
            self._lists[name] = self._slice(self._lists.get(name, []), start, end)
            return True

    def zadd(self, name: str, mapping) -> int:
        with self._lock:
            values = self._zsets.setdefault(name, {})
            changed = 0
            for member, score in mapping.items():
                normalized_member = self._normalize(member)
                normalized_score = float(score)
                if values.get(normalized_member) != normalized_score:
                    changed += 1
                values[normalized_member] = normalized_score
            return changed

    def zrange(self, name: str, start: int, end: int):
        with self._lock:
            ordered = [
                member
                for member, _ in sorted(
                    self._zsets.get(name, {}).items(),
                    key=lambda item: (item[1], item[0]),
                )
            ]
            return self._slice(ordered, start, end)

    def zrangebyscore(self, name: str, minimum, maximum):
        with self._lock:
            lower_bound = self._normalize_score_bound(minimum)
            upper_bound = self._normalize_score_bound(maximum)
            return [
                member
                for member, score in sorted(
                    self._zsets.get(name, {}).items(),
                    key=lambda item: (item[1], item[0]),
                )
                if lower_bound <= score <= upper_bound
            ]

    def zrem(self, name: str, *members) -> int:
        removed = 0
        with self._lock:
            values = self._zsets.get(name, {})
            for member in members:
                normalized_member = self._normalize(member)
                if normalized_member in values:
                    del values[normalized_member]
                    removed += 1
        return removed

    def _slice(self, values: list[str], start: int, end: int) -> list[str]:
        if not values:
            return []

        length = len(values)
        normalized_start = start + length if start < 0 else start
        normalized_end = end + length if end < 0 else end
        normalized_start = max(0, normalized_start)
        normalized_end = min(length - 1, normalized_end)

        if normalized_start >= length or normalized_start > normalized_end:
            return []
        return list(values[normalized_start:normalized_end + 1])

    def _normalize(self, value) -> str:
        return str(value)

    def _normalize_score_bound(self, value) -> float:
        if value in {"-inf", b"-inf"}:
            return float("-inf")
        if value in {"+inf", b"+inf", "inf", b"inf"}:
            return float("inf")
        return float(value)