"""
gas/Code.gs の「SHARED LOGIC」部分を、画面側で使う logic.js に書き出す。
チーム分け・対戦表づくりなどの計算を、サーバー（GAS）と画面で同じコードにしておくため。
使い方：python3 tools/build_logic.py   （Code.gs のその部分を直したら実行する）
"""
import pathlib, re
root = pathlib.Path(__file__).resolve().parent.parent
src = (root / 'gas' / 'Code.gs').read_text(encoding='utf-8')
m = re.search(r'// ===== SHARED LOGIC START =====\n(.*?)// ===== SHARED LOGIC END =====', src, re.S)
body = m.group(1)
out = ('/**\n * 共通の計算（自動生成：tools/build_logic.py が gas/Code.gs から書き出したもの。直接編集しないこと）\n */\n'
       '(function () {\n  \'use strict\';\n' + body +
       '\n  window.Logic = { TEAM_KEYS, num_, newId_, divideTeams, buildLeague, buildTournament, winnerOf, shuffle_, pairKey_ };\n})();\n')
(root / 'logic.js').write_text(out, encoding='utf-8')
print('logic.js を書き出しました（' + str(len(out)) + ' 文字）')
