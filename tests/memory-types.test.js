// 记忆卡「类型」的纯函数测试：规范化、目录汇总、大小写不敏感匹配。
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_CARD_TYPES,
  MAX_TYPE_NAME_LENGTH,
  normalizeTypeName,
  normalizeCardTypes,
  collectCardTypes,
  hasCardType,
  matchesCardType,
  buildTypeTree
} = require('../notice_note_client_pc/src/lib/memory-types');

test('normalizeTypeName 去掉 # 前缀与首尾空白，并截断长度', () => {
  assert.equal(normalizeTypeName('  限流  '), '限流');
  assert.equal(normalizeTypeName('#熔断'), '熔断');
  assert.equal(normalizeTypeName('##降级'), '降级');
  assert.equal(normalizeTypeName(null), '');
  assert.equal(normalizeTypeName('x'.repeat(MAX_TYPE_NAME_LENGTH + 10)).length, MAX_TYPE_NAME_LENGTH);
});

test('normalizeCardTypes 去空、大小写去重、保留首次写法、限制条数', () => {
  assert.deepEqual(normalizeCardTypes(['限流', ' 限流 ', '']), ['限流']);
  assert.deepEqual(normalizeCardTypes(['Redis', 'redis']), ['Redis']);
  assert.deepEqual(normalizeCardTypes('不是数组'), []);
  const many = Array.from({ length: MAX_CARD_TYPES + 5 }, (_, index) => `t${index}`);
  assert.equal(normalizeCardTypes(many).length, MAX_CARD_TYPES);
});

test('collectCardTypes 统计张数，一个类型被多张卡共用时累加', () => {
  const cards = [
    { types: ['限流', '熔断'] },
    { types: ['限流'] },
    { types: ['降级'] },
    { types: [] }
  ];
  const catalog = collectCardTypes(cards);
  const byName = Object.fromEntries(catalog.map((item) => [item.name, item.count]));
  assert.deepEqual(byName, { 限流: 2, 熔断: 1, 降级: 1 });
});

test('hasCardType 大小写不敏感，不修改原卡片', () => {
  const card = { types: ['Redis'] };
  assert.equal(hasCardType(card, 'redis'), true);
  assert.equal(hasCardType(card, ' #REDIS '), true);
  assert.equal(hasCardType(card, '限流'), false);
  assert.deepEqual(card.types, ['Redis']);
});

test('matchesCardType 认精确类型，也认父级前缀，但不跨段', () => {
  const card = { types: ['mysql.事务.细节'] };
  assert.equal(matchesCardType(card, 'mysql.事务.细节'), true);
  assert.equal(matchesCardType(card, 'mysql.事务'), true);
  assert.equal(matchesCardType(card, 'mysql'), true);
  assert.equal(matchesCardType(card, 'MYSQL.事务'), true);
  // 只按「整段」匹配：'mysql.事' 不是层级，不能命中
  assert.equal(matchesCardType(card, 'mysql.事'), false);
  // 反过来也不能拿子类型去命中父类型
  assert.equal(matchesCardType(card, 'mysql.事务.细节.补充'), false);
  assert.equal(matchesCardType({ types: ['独立标签'] }, '独立'), false);
});

test('buildTypeTree 把 a.b.c 折成树，父节点计数含子孙', () => {
  const tree = buildTypeTree([
    { name: 'mysql.事务.细节', count: 6 },
    { name: 'mysql.事务.地图', count: 1 },
    { name: 'mysql.索引.细节', count: 4 },
    { name: 'kafka.可靠性.细节', count: 6 },
    { name: '独立标签', count: 2 }
  ]);

  const mysql = tree.find((node) => node.name === 'mysql');
  assert.ok(mysql, '要有 mysql 根节点');
  assert.equal(mysql.depth, 0);
  assert.equal(mysql.full, 'mysql');
  assert.equal(mysql.count, 11, '根节点计数 = 所有子孙之和');

  const txn = mysql.children.find((node) => node.name === '事务');
  assert.equal(txn.depth, 1);
  assert.equal(txn.full, 'mysql.事务');
  assert.equal(txn.count, 7);
  assert.equal(txn.children.length, 2);
  assert.equal(txn.children.find((node) => node.name === '细节').count, 6);
  assert.equal(txn.children.find((node) => node.name === '地图').count, 1);

  const kafka = tree.find((node) => node.name === 'kafka');
  assert.equal(kafka.count, 6);

  // 单段标签不硬拆，直接当根节点
  const solo = tree.find((node) => node.name === '独立标签');
  assert.equal(solo.children.length, 0);
  assert.equal(solo.full, '独立标签');
  assert.equal(solo.count, 2);
});

test('buildTypeTree 大小写不同的同名层级并成一个节点', () => {
  const tree = buildTypeTree([
    { name: 'MySQL.索引', count: 2 },
    { name: 'mysql.事务', count: 3 }
  ]);
  assert.equal(tree.length, 1, '大小写不同不该拆成两个根');
  assert.equal(tree[0].count, 5);
  assert.deepEqual(
    tree[0].children.map((node) => node.name).sort(),
    ['事务', '索引'].sort()
  );
});
