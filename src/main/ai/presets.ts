/** 内置模型服务预设：均使用 OpenAI 兼容的 /chat/completions 接口 */
export type BalanceKind = 'deepseek' | 'moonshot' | 'siliconflow' | 'openrouter' | 'none';

export interface AiPreset {
  id: string;
  name: string;
  note: string;
  baseUrl: string;
  models: string[];
  balance: BalanceKind;
  local?: boolean;
}

export const AI_PRESETS: AiPreset[] = [
  {
    id: 'deepseek', name: 'DeepSeek 深度求索', note: '官方接口，支持余额查询',
    baseUrl: 'https://api.deepseek.com/v1', balance: 'deepseek',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'qwen', name: '通义千问 Qwen', note: '阿里云百炼兼容模式，开源模型齐全',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', balance: 'none',
    models: ['qwen-max', 'qwen-plus', 'qwen-turbo', 'qwen3-coder-plus', 'qwen3-235b-a22b'],
  },
  {
    id: 'kimi', name: 'Kimi 月之暗面', note: 'Moonshot 官方接口，支持余额查询',
    baseUrl: 'https://api.moonshot.cn/v1', balance: 'moonshot',
    models: ['kimi-k2-turbo-preview', 'kimi-k2-0905-preview', 'moonshot-v1-128k', 'moonshot-v1-32k'],
  },
  {
    id: 'zhipu', name: '智谱 GLM', note: 'GLM 系列开源模型',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4', balance: 'none',
    models: ['glm-4.6', 'glm-4.5', 'glm-4-plus', 'glm-4-flash'],
  },
  {
    id: 'minimax', name: 'MiniMax', note: 'MiniMax 文本模型',
    baseUrl: 'https://api.minimaxi.com/v1', balance: 'none',
    models: ['MiniMax-M2', 'MiniMax-Text-01'],
  },
  {
    id: 'doubao', name: '豆包 火山方舟', note: '接入点可使用模型名或推理接入点 ID',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', balance: 'none',
    models: ['doubao-seed-1-6-251015', 'doubao-seed-1-6-thinking-250715', 'doubao-1-5-pro-32k-250115'],
  },
  {
    id: 'siliconflow', name: '硅基流动 SiliconFlow', note: '聚合多家开源模型',
    baseUrl: 'https://api.siliconflow.cn/v1', balance: 'siliconflow',
    models: [
      'deepseek-ai/DeepSeek-V3.2', 'deepseek-ai/DeepSeek-R1',
      'Qwen/Qwen3-235B-A22B-Instruct-2507', 'Qwen/Qwen3-Coder-480B-A35B-Instruct',
      'moonshotai/Kimi-K2-Instruct-0905', 'zai-org/GLM-4.6',
    ],
  },
  {
    id: 'baichuan', name: '百川智能', note: 'Baichuan 系列模型',
    baseUrl: 'https://api.baichuan-ai.com/v1', balance: 'none',
    models: ['Baichuan4-Turbo', 'Baichuan4-Air'],
  },
  {
    id: 'stepfun', name: '阶跃星辰', note: 'Step 系列模型',
    baseUrl: 'https://api.stepfun.com/v1', balance: 'none',
    models: ['step-2-16k-exp', 'step-2-mini'],
  },
  {
    id: 'hunyuan', name: '腾讯混元', note: '腾讯云混元 OpenAI 兼容接口',
    baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', balance: 'none',
    models: ['hunyuan-turbos-latest', 'hunyuan-t1-latest'],
  },
  {
    id: 'qianfan', name: '百度千帆', note: '文心 / 开源模型兼容接口',
    baseUrl: 'https://qianfan.baidubce.com/v2', balance: 'none',
    models: ['ernie-4.5-turbo-128k', 'ernie-4.5-8k-preview'],
  },
  {
    id: 'openrouter', name: 'OpenRouter', note: '海外聚合平台，支持额度查询',
    baseUrl: 'https://openrouter.ai/api/v1', balance: 'openrouter',
    models: ['deepseek/deepseek-chat', 'qwen/qwen3-coder', 'z-ai/glm-4.6', 'moonshotai/kimi-k2'],
  },
  {
    id: 'ollama', name: 'Ollama 本地模型', note: '本机推理，无需 API Key',
    baseUrl: 'http://127.0.0.1:11434/v1', balance: 'none', local: true,
    models: ['qwen3:8b', 'deepseek-r1:8b', 'glm4:9b', 'llama3.1:8b'],
  },
  {
    id: 'lmstudio', name: 'LM Studio 本地模型', note: '本机推理，无需 API Key',
    baseUrl: 'http://127.0.0.1:1234/v1', balance: 'none', local: true,
    models: ['qwen3-8b', 'deepseek-r1-distill-qwen-7b'],
  },
  {
    id: 'custom', name: '自定义 OpenAI 兼容接口', note: '填写任意 HTTPS 地址（本机回环允许 HTTP）',
    baseUrl: '', balance: 'none', models: [],
  },
];

export function getPreset(id: string): AiPreset {
  return AI_PRESETS.find((p) => p.id === id) || AI_PRESETS[AI_PRESETS.length - 1];
}