const test = require('node:test');
const assert = require('node:assert/strict');
const { createSecretBox, SECRET_PREFIX } = require('../notice_note_client_pc/src/lib/secret-box');

// 假的加密器：真实环境是 Electron safeStorage（DPAPI/Keychain/libsecret），
// 这里用可逆前缀替身验证格式约定与降级路径，不依赖 Electron 运行时。
function createFakeCrypto(overrides = {}) {
  let available = true;
  const fake = {
    isAvailable: () => available,
    encryptString: (text) => Buffer.from(`fake:${text}`, 'utf8'),
    decryptString: (buffer) => {
      const stored = buffer.toString('utf8');
      if (!stored.startsWith('fake:')) {
        throw new Error('解密失败');
      }
      return stored.slice('fake:'.length);
    },
    setAvailable(value) {
      available = value;
    }
  };
  return Object.assign(fake, overrides);
}

test('seal 产出 enc:v1: 前缀的密文，open 能还原明文', () => {
  const box = createSecretBox(createFakeCrypto());
  const sealed = box.seal('sk-abcdef');
  assert.ok(sealed.startsWith(SECRET_PREFIX), sealed);
  assert.notEqual(sealed, 'sk-abcdef');
  assert.equal(box.open(sealed), 'sk-abcdef');
});

test('空串既不加密也不解密', () => {
  const box = createSecretBox(createFakeCrypto());
  assert.equal(box.seal(''), '');
  assert.equal(box.open(''), '');
});

test('旧的明文 Key 原样读回，不会因为升级丢配置', () => {
  const box = createSecretBox(createFakeCrypto());
  assert.equal(box.open('plain-key'), 'plain-key');
});

test('重复 seal 不会二次加密', () => {
  const box = createSecretBox(createFakeCrypto());
  const once = box.seal('sk-1');
  assert.equal(box.seal(once), once);
  assert.equal(box.open(box.seal(once)), 'sk-1');
});

test('平台不支持加密时退回明文存储', () => {
  const crypto = createFakeCrypto();
  crypto.setAvailable(false);
  const box = createSecretBox(crypto);
  assert.equal(box.seal('sk-2'), 'sk-2');
});

test('解密失败返回空串而不是密文（fail-closed）', () => {
  const box = createSecretBox(createFakeCrypto());
  const tampered = `${SECRET_PREFIX}${Buffer.from('garbage', 'utf8').toString('base64')}`;
  assert.equal(box.open(tampered), '');
});

test('加密函数缺失时也能安全降级', () => {
  const box = createSecretBox({});
  assert.equal(box.seal('sk-3'), 'sk-3');
  assert.equal(box.open('sk-3'), 'sk-3');
  assert.equal(box.seal(''), '');
});

test('sealConfig 只替换 apiKey，其余字段原样保留', () => {
  const box = createSecretBox(createFakeCrypto());
  const sealed = box.sealConfig({ baseUrl: 'https://x', model: 'm', apiKey: 'sk-4', enabled: true });
  assert.equal(sealed.baseUrl, 'https://x');
  assert.equal(sealed.model, 'm');
  assert.equal(sealed.enabled, true);
  assert.ok(sealed.apiKey.startsWith(SECRET_PREFIX));
  assert.equal(box.openConfig(sealed).apiKey, 'sk-4');
});

test('openConfig 对非对象/数组入参一律当空配置', () => {
  const box = createSecretBox(createFakeCrypto());
  assert.deepEqual(box.openConfig(null), {});
  assert.deepEqual(box.openConfig('x'), {});
  assert.deepEqual(box.openConfig(['a']), {});
});