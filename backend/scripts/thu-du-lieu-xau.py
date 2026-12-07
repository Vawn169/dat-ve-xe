# Cách chạy: backend chạy ở cổng 3000 trên database thử datve_test vừa nạp dữ liệu mẫu (có tài khoản khach/staff/admin@example.com),
# rồi: python3 backend/scripts/thu-du-lieu-xau.py   → in ra các API trả 5xx (không in gì sau 'số lời gọi' là đạt).
# Thử dữ liệu xấu cho mọi API trong swagger, gom các phản hồi 5xx. Chỉ chạy trên database thử (datve_test).
import json, sys, urllib.request, urllib.error, itertools, time
B = 'http://localhost:3000'
def req(method, path, body=None, token=None, raw=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    r = urllib.request.Request(B + path, data=data, method=method)
    if data is not None: r.add_header('Content-Type', 'application/json')
    if token: r.add_header('Authorization', 'Bearer ' + token)
    try:
        with urllib.request.urlopen(r, timeout=20) as res: return res.status, res.read()[:300]
    except urllib.error.HTTPError as e: return e.code, e.read()[:300]
    except Exception as e: return -1, str(e).encode()
def login_full(email):
    r = urllib.request.Request(B + '/api/auth/login', data=json.dumps({'email': email, 'password': 'Matkhau@123'}).encode(), method='POST', headers={'Content-Type': 'application/json'})
    return json.loads(urllib.request.urlopen(r).read())['data']['accessToken']
roles = {'anon': None, 'khach': login_full('khach@example.com'), 'staff': login_full('staff@example.com'), 'admin': login_full('admin@example.com')}
doc = json.loads(urllib.request.urlopen(B + '/api/docs-json').read())
schemas = doc.get('components', {}).get('schemas', {})
BAD_ID = ['99999999999999999999', '2147483648', '-1', '0', 'abc', '1.5', 'null', '%20']
BAD_Q = ['2026-99-99', 'XYZ', '-1', '99999999999999999999', 'abc', '', 'null', '[]', '1e309']
def bad_bodies(ref):
    out = [None, {}, [], 'x', 123, {'a': {'b': [1, {'c': None}]}}]
    sch = schemas.get(ref.split('/')[-1], {}) if ref else {}
    props = list(sch.get('properties', {}).keys())
    for val in [None, 99999999999999999999, -1, 'x' * 5000, [], {}, True, '2026-99-99', 1.5, '<script>']:
        out.append({p: val for p in props})
        for p in props: out.append({p: val})
    return out, props
fails = {}
calls = 0
for path, ops in doc['paths'].items():
    for method, op in ops.items():
        if method not in ('get', 'post', 'patch', 'put', 'delete'): continue
        params = op.get('parameters', [])
        pp = [p['name'] for p in params if p['in'] == 'path']
        qp = [p['name'] for p in params if p['in'] == 'query']
        ref = (op.get('requestBody', {}).get('content', {}).get('application/json', {}).get('schema', {}) or {}).get('$ref')
        paths = []
        if pp:
            for v in BAD_ID:
                p2 = path
                for n in pp: p2 = p2.replace('{' + n + '}', v)
                paths.append(p2)
            good = path
            for n in pp: good = good.replace('{' + n + '}', '1')
            paths.append(good)
        else: paths.append(path)
        tests = []
        for p2 in paths: tests.append((p2, None, None))
        base = paths[-1]
        for n in qp:
            for v in BAD_Q: tests.append((base + '?' + urllib.parse.quote(n) + '=' + urllib.parse.quote(v), None, None))
        if qp: tests.append((base + '?' + '&'.join(n + '=2026-02-30' for n in qp), None, None))
        if method in ('post', 'patch', 'put'):
            bodies, _ = bad_bodies(ref)
            for bd in bodies: tests.append((base, bd, None))
            tests.append((base, None, b'{"a":'))
            tests.append((base, None, b'\xff\xfe'))
        for role, tok in roles.items():
            for p2, bd, raw in tests:
                if 'logout' in p2: continue
                s, body = req(method.upper(), p2, bd, tok, raw)
                calls += 1
                if s >= 500 or s == -1:
                    key = (method.upper(), path, s)
                    fails.setdefault(key, []).append((role, p2, json.dumps(bd)[:120] if bd is not None else (raw or b'')[:20], body[:120]))
print('số lời gọi:', calls)
for (m, p, s), ex in sorted(fails.items()):
    print(f'{s} {m} {p}  ({len(ex)} lần)')
    for e in ex[:3]: print('    ', e)
