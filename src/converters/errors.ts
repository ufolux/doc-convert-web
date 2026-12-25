import type { MessageKey, Params } from '../i18n';

/**
 * 可以直接展示给用户的错误。只保存文案的键和参数，由界面按当前语言翻译
 * （转换代码在 Worker 里运行，不加载语言包）。
 */
export class UserError extends Error {
  constructor(
    readonly key: MessageKey,
    readonly params?: Params,
  ) {
    super(params ? `${key} ${JSON.stringify(params)}` : key);
  }
}
