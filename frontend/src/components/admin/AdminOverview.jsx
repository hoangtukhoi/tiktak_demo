import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { AlertTriangle, Circle, CircleSlash } from 'lucide-react';
import * as adminApi from '../../api/admin.api';
import { errMsg } from '../../api/axiosClient';
import { timeAgo } from '../../utils/format';
import { ROLE_LABEL } from '../../utils/constants';
import { Panel, StatTile, fmtNumber } from '../analytics/Charts';
import { LOG_LABEL, StatusStat, waitText } from './parts';

const REFRESH_MS = 30000;

const TODO = [
  { key: 'heldVideos', label: 'Video AI đang giữ lại', filter: 'held', tone: 'warn' },
  { key: 'pendingComments', label: 'Bình luận chờ duyệt', filter: 'comments', tone: 'warn' },
  { key: 'openReports', label: 'Báo cáo chờ xử lý', filter: 'videoReports', tone: 'danger' },
  { key: 'scanning', label: 'Video đang quét', filter: 'scanning', tone: 'neutral' },
];
const QUEUE_LABEL = { transcode: 'Chuyển mã video', dubbing: 'Lồng tiếng', caption: 'Phụ đề gốc' };

/** Trạng thái từng mô hình AI → [{ name, status, tone }] */
function modelRows(m) {
  if (!m) return [];
  if (!m.available) {
    const down = { status: 'AI service không phản hồi', tone: 'bad' };
    return [
      { name: 'AI service', ...down },
      m.comment && { name: 'Kiểm duyệt bình luận', status: m.comment.engine === 'off' ? 'Đang tắt' : 'Dùng bộ lọc từ khoá', tone: 'warn' },
    ].filter(Boolean);
  }
  if (m.mock) return [{ name: 'AI service', status: 'Chế độ demo (AI_MOCK)', tone: 'warn' }];
  // null = AI service bản cũ không báo trạng thái này
  const lazy = (loaded, extra) => (loaded === null || loaded === undefined
    ? { status: 'Không rõ', tone: 'neutral' }
    : loaded ? { status: `Sẵn sàng${extra ? ` · ${extra}` : ''}`, tone: 'good' } : { status: 'Chưa nạp · tự nạp khi dùng', tone: 'neutral' });
  const c = m.comment;
  return [
    { name: 'PhoWhisper', ...lazy(m.whisper, 'tiếng Việt') },
    { name: 'Whisper đa ngôn ngữ', ...lazy(m.whisperMultilingual, 'nhận diện') },
    { name: 'Dịch máy', ...lazy(m.translator) },
    { name: 'Giọng đọc', status: m.tts ? `Sẵn sàng · ${m.tts}` : 'Không rõ', tone: m.tts ? 'good' : 'neutral' },
    { name: 'Quét NSFW', ...(m.nsfwError ? { status: `Lỗi: ${m.nsfwError}`, tone: 'bad' } : lazy(m.nsfw)) },
    {
      name: 'Kiểm duyệt bình luận',
      ...(!c ? { status: 'Không rõ', tone: 'neutral' }
        : c.engine === 'model' ? { status: `Sẵn sàng · ${c.model || 'model NLP'}`, tone: 'good' }
          : c.engine === 'off' ? { status: 'Đang tắt', tone: 'warn' }
            : { status: `Bộ lọc từ khoá · ${c.reason}`, tone: 'warn' }),
    },
  ];
}

const logTarget = (l) => {
  const d = l.details || {};
  if (l.action === 'change_role') return `${d.username || ''} · ${ROLE_LABEL[d.previousRole] || d.previousRole} → ${ROLE_LABEL[d.role] || d.role}`;
  return d.username || d.title || d.content || '';
};

export default function AdminOverview({ onGo, isAdmin }) {
  const [data, setData] = useState(null);
  const [, tick] = useState(0);

  const load = useCallback(() => adminApi.getOverview().then(setData).catch((e) => toast.error(errMsg(e))), []);
  useEffect(() => {
    load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, REFRESH_MS);
    const clock = setInterval(() => tick((n) => n + 1), 10000); // cập nhật chữ "cập nhật X giây trước"
    return () => { clearInterval(t); clearInterval(clock); };
  }, [load]);

  const sk = (h) => <div className="skeleton rounded-2xl" style={{ height: h }} />;
  const ago = data ? Math.max(0, Math.round((Date.now() - new Date(data.generatedAt)) / 1000)) : null;
  const t = data?.today;

  return (
    <div>
      <p className="mb-5 text-sm text-fg-muted">
        Hôm nay theo giờ Việt Nam{data && <> · cập nhật {ago < 60 ? `${ago} giây` : `${Math.round(ago / 60)} phút`} trước · tự làm mới mỗi 30 giây</>}
      </p>

      <h2 className="mb-3 text-lg font-extrabold">Việc cần làm</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {TODO.map((it) => {
          const v = data?.todo?.[it.key];
          const busy = v?.count > 0;
          const color = !busy ? 'text-fg' : it.tone === 'danger' ? 'text-danger' : it.tone === 'warn' ? 'text-warn' : 'text-fg';
          return (
            <div key={it.key} className="card flex flex-col p-5">
              <p className="label">{it.label}</p>
              <p className={`mt-2 tabular text-3xl font-bold ${color}`}>{v ? fmtNumber(v.count) : <span className="skeleton inline-block h-9 w-12 rounded-lg" />}</p>
              <p className="mt-1 min-h-[16px] text-xs text-fg-subtle">{busy ? `Chờ lâu nhất ${waitText(v.oldestAt)}` : v ? 'Không có việc' : ''}</p>
              <button onClick={() => onGo(it.key === 'openReports' && !v.videos ? 'contentReports' : it.filter)} disabled={!busy}
                className="mt-3 self-start rounded-full bg-surface-2 px-3 py-1 text-xs font-bold transition hover:bg-surface-3 disabled:opacity-40">
                {it.key === 'scanning' ? 'Xem' : 'Xử lý'}
              </button>
            </div>
          );
        })}
      </div>

      <h2 className="mb-3 mt-8 text-lg font-extrabold">Hôm nay so với hôm qua</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatTile label="Người dùng mới" metric={t?.newUsers} compareLabel="so với hôm qua" />
        <StatTile label={'Người dùng hoạt động'} metric={t?.activeUsers} compareLabel="so với hôm qua" />
        <StatTile label="Video mới" metric={t?.newVideos} compareLabel="so với hôm qua" />
        <StatTile label="Lượt xem" metric={t?.views} compareLabel="so với hôm qua" />
        <StatTile label="Bản lồng tiếng" metric={t?.dubs} compareLabel="so với hôm qua" />
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-[1.25fr_1fr]">
        <Panel title="Sức khoẻ hệ thống" subtitle="Mô hình AI và hàng đợi xử lý nền">
          {data ? (
            <>
              <div className="grid gap-2 sm:grid-cols-2">
                {modelRows(data.models).map((r) => (
                  <StatusStat key={r.name} icon={r.tone === 'bad' ? CircleSlash : r.tone === 'warn' ? AlertTriangle : Circle} tone={r.tone} label={r.status} value={<span className="text-sm">{r.name}</span>} />
                ))}
              </div>
              {data.queues.available ? (
                <table className="mt-5 w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-xs text-fg-muted">
                      <th className="py-2 text-left font-semibold">Hàng đợi</th>
                      <th className="py-2 text-right font-semibold">Đang chờ</th>
                      <th className="py-2 text-right font-semibold">Đang chạy</th>
                      <th className="py-2 text-right font-semibold">Lỗi 24 giờ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.queues.items.map((q) => (
                      <tr key={q.key} className="border-b border-line last:border-0">
                        <td className="py-2">{QUEUE_LABEL[q.key] || q.key}</td>
                        <td className="tabular py-2 text-right">{q.waiting}</td>
                        <td className="tabular py-2 text-right">{q.active}</td>
                        <td className={`tabular py-2 text-right ${q.failed24h ? 'font-bold text-danger' : 'text-fg-muted'}`}>{q.failed24h}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <p className="mt-4 text-sm text-fg-muted">Không đọc được hàng đợi (Redis không phản hồi).</p>}
            </>
          ) : sk(280)}
        </Panel>

        <Panel
          title="Hoạt động gần đây"
          subtitle={isAdmin ? 'Từ nhật ký quản trị' : 'Các thao tác kiểm duyệt gần nhất'}
          action={isAdmin && <button onClick={() => onGo('logs')} className="text-sm font-semibold text-brand-text hover:underline">Xem nhật ký</button>}
        >
          {data ? (
            data.recentLogs.length ? (
              <ul className="divide-y divide-line text-sm">
                {data.recentLogs.map((l) => (
                  <li key={l._id} className="flex justify-between gap-3 py-2.5">
                    <span className="min-w-0">
                      <b className="font-semibold">{l.adminId?.username || 'Hệ thống'}</b> · {LOG_LABEL[l.action] || l.action}
                      {logTarget(l) && <span className="ml-1 text-fg-muted">“{String(logTarget(l)).slice(0, 60)}”</span>}
                    </span>
                    <span className="shrink-0 text-xs text-fg-subtle">{timeAgo(l.createdAt)}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="py-6 text-center text-sm text-fg-subtle">Chưa có thao tác nào</p>
          ) : sk(280)}
        </Panel>
      </div>
    </div>
  );
}
