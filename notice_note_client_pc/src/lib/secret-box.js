// 敏感字段落盘封装：API Key 之类只该存在于「内存明文 + 磁盘密文」两种形态。
// 实际加密交给 Electron safeStorage（Windows DPAPI / macOS Keychain / Linux libsecret），
// 这里只负责格式约定与降级：平台不支持或加解密失败时退回明文，绝不让应用因此起不来。
//
// 密文格式：enc:v1:<base64>，后缀带版本号，将来换算法可以并存读取。
const PREFIX = 'enc:v1:';

function toBuffer(encrypted) {
  if (Buffer.isBuffer(encrypted)) {
    return encrypted;
  }
  if (encrypted instanceof Uint8Array) {
    return Buffer.from(encrypted);
  }
  if (typeof encrypted === 'string') {
    return Buffer.from(encrypted, 'utf8');
  }
  throw new TypeError('encryptString 必须返回 Buffer 或字符串');
}

function createSecretBox(crypto = {}) {
  const {
    isAvailable = () => false,
    encryptString,
    decryptString
  } = crypto;

  function isSealed(value) {
    return typeof value === 'string' && value.startsWith(PREFIX);
  }

  function seal(value) {
    if (typeof value !== 'string' || !value) {
      return '';
    }
    // already sealed: 重复保存不应二次加密
    if (isSealed(value)) {
      return value;
    }
    if (typeof encryptString !== 'function' || !isAvailable()) {
      return value;
    }
    try {
      return PREFIX + toBuffer(encryptString(value)).toString('base64');
    } catch {
      // 加密不可用（例如 Linux 没有 keyring）：明文落盘也好过丢配置，
      // 用户下次启动仍能看到自己的 Key。
      return value;
    }
  }

  // 解密失败时返回空串而不是原始密文：把密文当 Key 发给网关只会得到看不懂的 401。
  // 用户在设置里重新填一次即可恢复。
  function open(value) {
    if (typeof value !== 'string') {
      return '';
    }
    if (!isSealed(value)) {
      return value;
    }
    if (typeof decryptString !== 'function') {
      return '';
    }
    try {
      return decryptString(Buffer.from(value.slice(PREFIX.length), 'base64'));
    } catch {
      return '';
    }
  }

  // 对「含 apiKey 的配置对象」批量处理：只动 apiKey，其它字段原样带过去。
  function sealConfig(config) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      return config;
    }
    return { ...config, apiKey: seal(config.apiKey) };
  }

  function openConfig(config) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      return {};
    }
    return { ...config, apiKey: open(config.apiKey) };
  }

  return { seal, open, isSealed, sealConfig, openConfig, PREFIX };
}

module.exports = { createSecretBox, SECRET_PREFIX: PREFIX };