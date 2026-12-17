import { describe, expect, it } from 'vitest';
import {
  AI_ROOM_PREFIX,
  LOCAL_ROOM,
  describeRoom,
  difficultyOf,
  parseRoom,
} from '../../src/roomCode.js';

/**
 * 房间号解析测试
 *
 * 这个文件守的是「一份输入决定一切」：
 * 房间号 → 模式 / 难度 / 是否猜拳 / AI 是否占中心。
 */

describe('本地双人（BD）', () => {
  it('BD 解析为本地双人', () => {
    const p = parseRoom('BD');
    expect(p.mode).toBe('local');
    expect(p.error).toBeNull();
  });

  it('BD 不需要猜拳', () => {
    /*
     * 同一台机器上两个人交替落子，没有「谁先手」的争议 ——
     * 这是唯一不需要猜拳的模式。
     */
    expect(parseRoom('BD').needsRps).toBe(false);
  });

  it('大小写不敏感', () => {
    expect(parseRoom('bd').mode).toBe('local');
    expect(parseRoom('Bd').mode).toBe('local');
    expect(parseRoom(' bd ').mode).toBe('local');
  });

  it('本地双人没有 AI 难度', () => {
    const p = parseRoom('BD');
    expect(p.difficulty).toBeNull();
    expect(p.aiIndex).toBeNull();
    expect(p.aiTakesCenter).toBe(false);
  });
});

describe('人机（AI 家族）', () => {
  it('裸 AI 默认普通', () => {
    const p = parseRoom('AI');
    expect(p.mode).toBe('ai');
    expect(p.difficulty).toBe('normal');
    expect(p.aiIndex).toBe(1);
  });

  it('AI#0 是简单', () => {
    expect(parseRoom('AI#0').difficulty).toBe('easy');
  });

  it('AI#1 是普通', () => {
    expect(parseRoom('AI#1').difficulty).toBe('normal');
  });

  it('AI#2 是困难', () => {
    expect(parseRoom('AI#2').difficulty).toBe('hard');
  });

  it('AI#3 是专家', () => {
    expect(parseRoom('AI#3').difficulty).toBe('expert');
  });

  it('AI#4 及以上仍是专家档位', () => {
    expect(parseRoom('AI#4').difficulty).toBe('expert');
    expect(parseRoom('AI#9').difficulty).toBe('expert');
    expect(parseRoom('AI#99').difficulty).toBe('expert');
  });

  it('AI#4 及以上开局占中心宫', () => {
    /*
     * 这是比「专家」更硬的对手：中心宫（5）的中心格（5）预置给 AI。
     */
    expect(parseRoom('AI#4').aiTakesCenter).toBe(true);
    expect(parseRoom('AI#5').aiTakesCenter).toBe(true);
    expect(parseRoom('AI#99').aiTakesCenter).toBe(true);
  });

  it('AI#3 及以下不占中心', () => {
    expect(parseRoom('AI').aiTakesCenter).toBe(false);
    expect(parseRoom('AI#0').aiTakesCenter).toBe(false);
    expect(parseRoom('AI#1').aiTakesCenter).toBe(false);
    expect(parseRoom('AI#2').aiTakesCenter).toBe(false);
    expect(parseRoom('AI#3').aiTakesCenter).toBe(false);
  });

  it('人机也要猜拳', () => {
    // 人类不该因为「对手是电脑」就白拿先手
    expect(parseRoom('AI').needsRps).toBe(true);
    expect(parseRoom('AI#0').needsRps).toBe(true);
    expect(parseRoom('AI#4').needsRps).toBe(true);
  });

  it('大小写不敏感', () => {
    expect(parseRoom('ai#2').difficulty).toBe('hard');
    expect(parseRoom('Ai#0').difficulty).toBe('easy');
  });

  it('非法 AI 格式报错', () => {
    for (const bad of ['AI#', 'AI#x', 'AI#1.5', 'AI1', 'AI#-1', 'AI-1']) {
      const p = parseRoom(bad);
      expect(p.error, `${bad} 应报错`).not.toBeNull();
    }
  });

  it('AI# 后面是超大数字算专家', () => {
    const p = parseRoom('AI#999999');
    // 只要不溢出就算合法，难度仍是专家
    expect(p.difficulty).toBe('expert');
  });
});

describe('联机（其他任意房间号）', () => {
  it('普通房间号是联机', () => {
    const p = parseRoom('1234');
    expect(p.mode).toBe('online');
    expect(p.error).toBeNull();
  });

  it('联机要猜拳', () => {
    expect(parseRoom('1234').needsRps).toBe(true);
  });

  it('中文房间号也能用', () => {
    expect(parseRoom('我的房间').mode).toBe('online');
  });
});

describe('空输入', () => {
  it('空字符串报错', () => {
    expect(parseRoom('').error).not.toBeNull();
    expect(parseRoom('   ').error).not.toBeNull();
  });
});

describe('难度阶梯', () => {
  it('序号映射正确', () => {
    expect(difficultyOf(0).difficulty).toBe('easy');
    expect(difficultyOf(1).difficulty).toBe('normal');
    expect(difficultyOf(2).difficulty).toBe('hard');
    expect(difficultyOf(3).difficulty).toBe('expert');
  });

  it('越界后钳制在两端', () => {
    expect(difficultyOf(-5).difficulty).toBe('easy');
    expect(difficultyOf(999).difficulty).toBe('expert');
  });
});

describe('界面说明文案', () => {
  it('本地双人说明里写明不用猜拳', () => {
    expect(describeRoom(parseRoom('BD'))).toContain('不用猜拳');
  });

  it('AI#4 说明里写明占中心', () => {
    expect(describeRoom(parseRoom('AI#4'))).toContain('中心');
  });

  it('普通 AI 说明带难度名', () => {
    expect(describeRoom(parseRoom('AI#2'))).toContain('困难');
  });

  it('报错时直接回错误信息', () => {
    const p = parseRoom('AI#x');
    expect(describeRoom(p)).toBe(p.error);
  });
});

describe('常量', () => {
  it('导出的常量与解析一致', () => {
    expect(parseRoom(LOCAL_ROOM).mode).toBe('local');
    expect(parseRoom(AI_ROOM_PREFIX).mode).toBe('ai');
  });
});
