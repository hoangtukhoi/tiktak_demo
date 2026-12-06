import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Download } from 'lucide-react';
import Avatar from '../common/Avatar';
import { downloadAdminCsv, getAdminAnalytics } from '../../api/analytics.api';
import { errMsg } from '../../api/axiosClient';
import { langDisplayName } from '../../hooks/useCaptions';
import { REPORT_REASON_LABEL } from '../../utils/constants';
import { BarList, COLORS, DataTable, EmptyNote, LineChart, Panel, StatTile, fmtNumber, fmtPct, fmtSeconds, shortDate } from './Charts';
import { DateRangePicker, Thumb, rangeLabel } from '../admin/parts';

const GROWTH = [
  ['views', 'Lượt xem'],
  ['activeViewers', 'Người xem hoạt động'],
  ['newUsers', 'Người dùng mới'],
  ['newVideos', 'Video mới'],
  ['dubs', 'Bản lồng tiếng'],
];

const fmtBytes = (b) => {
  if (!b) return '0 MB';
  const gb = b / 1024 ** 3;
  return gb >= 1 ? `${gb.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} GB` : `${Math.round(b / 1024 ** 2).toLocaleString('vi-VN')} MB`;
};
const viDay = (key) => key && key.split('-').reverse().join('/');

function Stat({ value, label }) {
  return (
    <div className="rounded-2xl bg-surface-2/60 px-4 py-3">
      <p className="tabular text-xl font-bold">{value}</p>
      <p className="text-xs text-fg-muted">{label}</p>
    </div>
  );
}

/** Tab Thống kê của admin (Quản trị → Thống kê) */
export default function AdminAnalytics() {
  const [range, setRange] = useState(30);
  const [metric, setMetric] = useState('views');
  const [data, setData] = useState(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    let alive = true;
    setData(null);
    getAdminAnalytics(range).then((d) => alive && setData(d)).catch((e) => toast.error(errMsg(e)));
    return () => { alive = false; };
  }, [range]);

  const exportCsv = async () => {
    setExporting(true);
    try { await downloadAdminCsv(range); } catch (e) { toast.error(errMsg(e)); }
    setExporting(false);
  };

  const s = data?.summary;
  const m = data?.moderation;
  const p = data?.pipeline;
  const w = data?.watch;
  const metricLabel = GROWTH.find(([k]) => k === metric)?.[1];
  const sk = (h) => <div className="skeleton rounded-2xl" style={{ height: h }} />;
  const showRetention = s && s.retention7d.value !== null;

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-fg-muted">
          {data ? <>Tổng: <b className="tabular text-fg">{fmtNumber(data.totals.users)}</b> người dùng · <b className="tabular text-fg">{fmtNumber(data.totals.videos)}</b> video · <b className="tabular text-fg">{fmtNumber(data.totals.views)}</b> lượt xem tích luỹ</> : ' '}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <DateRangePicker value={range} onChange={setRange} />
          <button onClick={exportCsv} disabled={exporting || !data} className="btn btn-sm inline-flex items-center gap-1.5 border border-line hover:bg-surface-2 disabled:opacity-50">
            <Download size={14} /> {exporting ? 'Đang xuất…' : 'Xuất CSV'}
          </button>
        </div>
      </div>

      {/* ── KPI ── */}
      <div className={`grid grid-cols-2 gap-3 lg:grid-cols-3 ${showRetention ? 'xl:grid-cols-6' : 'xl:grid-cols-5'}`}>
        <StatTile label="Người dùng mới" metric={s?.newUsers} />
        <StatTile label={'Người dùng hoạt động'} metric={s?.activeUsers} hint="đăng nhập hoặc xem video" />
        <StatTile label="Video mới" metric={s?.newVideos} />
        <StatTile label="Lượt xem" metric={s?.views} />
        <StatTile label="Tương tác" metric={s?.interactions} hint={s ? `${fmtNumber(s.likes.value)} thích · ${fmtNumber(s.comments.value)} bình luận` : null} />
        {showRetention && (
          <StatTile label="Giữ chân sau 7 ngày" metric={s.retention7d} format={fmtPct} points hint={`${s.retention7d.cohort} người đăng ký 8–14 ngày trước`} />
        )}
      </div>

      {/* ── Tăng trưởng ── */}
      <Panel
        className="mt-6"
        title="Tăng trưởng theo ngày"
        subtitle={data ? `${metricLabel} · ${viDay(data.period.from)} – ${viDay(data.period.to)} so với ${viDay(data.previousPeriod.from)} – ${viDay(data.previousPeriod.to)}` : ' '}
        action={
          <div className="flex flex-wrap gap-1.5">
            {GROWTH.map(([k, label]) => (
              <button key={k} onClick={() => setMetric(k)} className={`rounded-full px-3 py-1 text-xs font-bold transition ${metric === k ? 'bg-fg text-bg' : 'bg-surface-2 text-fg-muted hover:text-fg'}`}>{label}</button>
            ))}
          </div>
        }
        table={data && (
          <DataTable
            columns={[
              { key: 'date', label: 'Ngày', format: shortDate },
              ...GROWTH.map(([k, l]) => ({ key: k, label: l, align: 'right', format: fmtNumber })),
              { key: 'likes', label: 'Thích', align: 'right', format: fmtNumber },
              { key: 'comments', label: 'Bình luận', align: 'right', format: fmtNumber },
            ]}
            rows={[...data.series].reverse()}
          />
        )}
      >
        {data ? (
          <LineChart
            data={data.series}
            series={[
              { key: metric, label: 'Kỳ này', color: COLORS.series[0] },
              { key: `prev_${metric}`, label: 'Kỳ trước', color: 'rgb(var(--fg-subtle))', dashed: true },
            ]}
          />
        ) : sk(280)}
      </Panel>

      {/* ── Chất lượng xem · Tương tác · Bản âm thanh ── */}
      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Panel title="Chất lượng xem" subtitle="Người xem có ở lại với video không">
          {w ? (
            w.views ? (
              <div className="grid grid-cols-2 gap-3">
                <Stat value={fmtSeconds(w.avgWatchSec)} label="Thời gian xem trung bình" />
                <Stat value={fmtPct(w.completionRate)} label="Tỷ lệ xem hết" />
                <Stat value={fmtPct(w.earlyDropRate)} label="Lướt qua trong 3 giây đầu" />
                <Stat value={w.viewsPerViewer === null ? '—' : w.viewsPerViewer.toLocaleString('vi-VN')} label="Lượt xem / người xem" />
              </div>
            ) : <EmptyNote>Chưa có lượt xem nào trong kỳ.</EmptyNote>
          ) : sk(200)}
        </Panel>
        <Panel title="Tương tác" subtitle={s ? `Tỷ lệ tương tác ${fmtPct(s.engagementRate.value)} · (thích + bình luận) / lượt xem` : ' '}>
          {data ? (
            <BarList items={[
              { label: 'Thích', value: data.engagement.likes },
              { label: 'Bình luận', value: data.engagement.comments },
              { label: 'Lưu', value: data.engagement.saves },
              { label: 'Chia sẻ', value: data.engagement.shares },
              { label: 'Đăng lại', value: data.engagement.reposts },
            ]} empty="Chưa có tương tác trong kỳ" />
          ) : sk(200)}
        </Panel>
        <Panel
          title="Người xem nghe bản nào"
          subtitle={data?.audio.since ? `Bật phụ đề ở ${fmtPct(data.audio.captionsOnPct)} lượt xem · ghi từ ngày ${viDay(data.audio.since)}` : 'Chưa có dữ liệu'}
        >
          {data ? (
            data.audio.since && data.audio.views ? (
              <BarList
                items={data.audio.items.map((a, i) => ({ label: a.lang ? `Lồng tiếng ${langDisplayName(a.lang)}` : 'Âm thanh gốc', value: a.views, sub: fmtPct(a.pct), key: i }))}
                color={COLORS.series[1]}
              />
            ) : <EmptyNote>Bản âm thanh người xem chọn được ghi từ bản cập nhật này. Lượt xem trước đó tính là âm thanh gốc.</EmptyNote>
          ) : sk(200)}
        </Panel>
      </div>

      {/* ── Video nổi bật ── */}
      <Panel
        className="mt-6"
        title="Video nổi bật"
        subtitle={data?.topVideos.basis === 'all_time' ? 'Theo tổng lượt xem (kỳ này chưa có lượt xem) · không tính video đã gỡ / đã xoá' : 'Xếp theo lượt xem trong kỳ · không tính video đã gỡ / đã xoá / đang chờ duyệt'}
      >
        {data ? (
          data.topVideos.items.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className="border-b border-line text-xs text-fg-muted">
                    <th className="py-2 text-left font-semibold">Video</th>
                    <th className="py-2 text-right font-semibold">Lượt xem</th>
                    <th className="py-2 text-right font-semibold">Xem hết</th>
                    <th className="py-2 text-right font-semibold">Tương tác</th>
                    <th className="py-2 pl-4 text-left font-semibold">Bản lồng tiếng</th>
                  </tr>
                </thead>
                <tbody>
                  {data.topVideos.items.map((v) => (
                    <tr key={v._id} className="border-b border-line last:border-0">
                      <td className="py-2">
                        <Link to={`/admin/videos/${v._id}/analytics`} className="flex items-center gap-3 hover:text-brand-text" title="Xem phân tích video">
                          <Thumb src={v.thumbnailUrl} className="h-11 w-8" />
                          <span className="min-w-0"><span className="line-clamp-1 font-semibold">{v.title}</span><span className="text-xs text-fg-subtle">@{v.author?.username}</span></span>
                        </Link>
                      </td>
                      <td className="tabular py-2 text-right font-bold">{fmtNumber(v.views)}</td>
                      <td className="tabular py-2 text-right">{fmtPct(v.completionRate)}</td>
                      <td className="tabular py-2 text-right">{fmtPct(v.engagementRate)}</td>
                      <td className="py-2 pl-4 text-fg-muted">{v.dubLangs?.length ? v.dubLangs.map((l) => langDisplayName(l)).join(', ') : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <EmptyNote>Chưa có video nào.</EmptyNote>
        ) : sk(300)}
      </Panel>

      {/* ── Nhà sáng tạo · Hashtag · Tải lên · Báo cáo ── */}
      <div className="mt-6 grid gap-6 lg:grid-cols-2 xl:grid-cols-4">
        <Panel title="Nhà sáng tạo nổi bật" subtitle={data?.topCreators.basis === 'all_time' ? 'Theo số người theo dõi' : 'Theo lượt xem trong kỳ'}>
          {data ? (
            <ol className="space-y-2.5">
              {data.topCreators.items.slice(0, 6).map((u) => (
                <li key={u._id}>
                  <Link to={`/profile/${u.username}`} className="flex items-center gap-3 rounded-xl p-1 transition hover:bg-surface-2">
                    <Avatar user={u} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-1 text-sm font-semibold">{u.username}</span>
                      <span className="text-xs text-fg-subtle">
                        {fmtNumber(u.videoCount || 0)} video{data.topCreators.basis === 'period' && ` · ${fmtNumber(u.views)} lượt xem`}{u.newFollowers ? ` · ${u.newFollowers > 0 ? '+' : ''}${u.newFollowers} theo dõi` : ''}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
              {!data.topCreators.items.length && <p className="py-6 text-center text-sm text-fg-subtle">Chưa có dữ liệu</p>}
            </ol>
          ) : sk(260)}
        </Panel>
        <Panel title="Hashtag thịnh hành" subtitle="Video đăng trong kỳ · so với kỳ trước">
          {data ? (
            <BarList
              items={data.hashtags.slice(0, 6).map((h) => ({
                label: `#${h.tag}`,
                value: h.videos,
                sub: h.change === null ? 'mới' : `${h.change > 0 ? '+' : h.change < 0 ? '−' : ''}${Math.abs(h.change).toLocaleString('vi-VN')}%`,
              }))}
              format={(n) => `${n} video`}
              empty="Chưa có video mới gắn hashtag"
            />
          ) : sk(260)}
        </Panel>
        <Panel title="Tải lên và xử lý" subtitle={`Video tải lên trong ${rangeLabel(range)}`}>
          {p ? (
            <div className="grid grid-cols-1 gap-3">
              <Stat value={fmtNumber(p.uploads)} label="Lượt tải lên" />
              <Stat value={fmtPct(p.successRate)} label="Chuyển mã thành công" />
              <Stat value={fmtSeconds(p.medianProcessingSec)} label={p.medianProcessingSec == null ? "Chuyển mã trung vị · chỉ đo video mới" : "Chuyển mã trung vị"} />
              <Stat value={fmtBytes(p.storageBytes)} label="Dung lượng dùng thêm" />
            </div>
          ) : sk(260)}
        </Panel>
        <Panel title="Báo cáo theo lý do" subtitle={m ? `${fmtNumber(m.reportsTotal)} báo cáo · xử lý trung vị ${m.medianResolveMinutes === null ? '—' : m.medianResolveMinutes < 60 ? `${m.medianResolveMinutes} phút` : `${Math.round(m.medianResolveMinutes / 6) / 10} giờ`}` : ' '}>
          {m ? (
            <BarList items={m.reportsByReason.slice(0, 6).map((r) => ({ label: REPORT_REASON_LABEL[r.reason] || r.reason, value: r.count }))} color={COLORS.series[1]} empty="Không có báo cáo trong kỳ" />
          ) : sk(260)}
        </Panel>
      </div>

      {data && <p className="mt-6 text-right tabular text-[11px] text-fg-subtle">Cập nhật {new Date(data.generatedAt).toLocaleTimeString('vi-VN')} · làm mới mỗi 5 phút · múi giờ {data.timezone}</p>}
    </div>
  );
}
