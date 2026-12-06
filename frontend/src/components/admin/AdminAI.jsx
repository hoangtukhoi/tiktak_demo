import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { getAdminAIAnalytics } from '../../api/analytics.api';
import { errMsg } from '../../api/axiosClient';
import { langDisplayName } from '../../hooks/useCaptions';
import { BarList, COLORS, EmptyNote, Panel, fmtNumber, fmtPct, fmtSeconds } from '../analytics/Charts';
import { DateRangePicker, Thumb, rangeLabel } from './parts';

const pct = (v) => `${Math.round(v * 100)}%`;
const lang = (code) => (code === 'unknown' ? 'Không rõ' : langDisplayName(code));

/** Cột điểm 0–100% chia 10 khoảng; tô màu khác từ ngưỡng `mark` trở lên */
function Histogram({ buckets, mark, marks = [] }) {
  const max = Math.max(1, ...buckets);
  const total = buckets.reduce((a, b) => a + b, 0);
  if (!total) return <p className="py-6 text-center text-sm text-fg-subtle">Chưa có điểm nào trong kỳ</p>;
  return (
    <div>
      <div className="flex h-28 items-end gap-1" role="img" aria-label="Phân bố điểm">
        {buckets.map((n, i) => (
          <div key={i} className="group relative flex-1" style={{ height: '100%' }} title={`${i * 10}–${i * 10 + 10}%: ${n}`}>
            <div className="absolute bottom-0 w-full rounded-t-sm" style={{ height: `${Math.max(n ? 3 : 0, (n / max) * 100)}%`, background: i / 10 >= mark ? COLORS.series[1] : COLORS.series[0] }} />
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap justify-between gap-2 text-xs text-fg-muted">
        <span>0%</span>
        {marks.map((m) => <span key={m}>{m}</span>)}
        <span>100%</span>
      </div>
    </div>
  );
}

function Stat({ value, label, tone }) {
  return (
    <div className="rounded-2xl bg-surface-2/60 px-4 py-3">
      <p className={`tabular text-2xl font-bold ${tone || ''}`}>{value}</p>
      <p className="text-xs text-fg-muted">{label}</p>
    </div>
  );
}

const Line = ({ label, value }) => (
  <div className="flex items-baseline justify-between gap-3 border-t border-line py-2 text-sm first:border-0"><span className="text-fg-muted">{label}</span><b className="tabular shrink-0">{value}</b></div>
);

export default function AdminAI() {
  const [range, setRange] = useState(7);
  const [data, setData] = useState(null);
  const [showLow, setShowLow] = useState(false);

  useEffect(() => {
    let alive = true;
    setData(null);
    getAdminAIAnalytics(range).then((d) => alive && setData(d)).catch((e) => toast.error(errMsg(e)));
    return () => { alive = false; };
  }, [range]);

  const sk = (h) => <div className="skeleton rounded-2xl" style={{ height: h }} />;
  const n = data?.nsfw;
  const c = data?.comments;
  const d = data?.dubbing;
  const cap = data?.captions;
  const s = data?.search;

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-fg-muted">Các mô hình làm việc thế nào và người kiểm duyệt phải sửa lại bao nhiêu · {rangeLabel(range)}</p>
        <DateRangePicker value={range} onChange={setRange} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel
          title="Quét NSFW video"
          subtitle={n ? `Video tải lên trong kỳ · giữ lại khi có khung hình ≥ ${pct(n.config.reviewThreshold)} · ${n.config.mode === 'auto' ? `tự gỡ khi ≥ ${pct(n.config.rejectRatio)} khung hình vượt ${pct(n.config.rejectThreshold)}` : 'không tự gỡ'}` : ' '}
        >
          {n ? (
            <>
              <div className="grid grid-cols-3 gap-3">
                <Stat value={fmtNumber(n.passed)} label="Cho qua" />
                <Stat value={fmtNumber(n.held)} label="Giữ lại chờ duyệt" tone={n.held ? 'text-warn' : ''} />
                <Stat value={fmtNumber(n.autoRemoved)} label="Tự gỡ" tone={n.autoRemoved ? 'text-danger' : ''} />
              </div>
              <div className="mt-4">
                <Line label="Video AI giữ lại được người duyệt cho hiện" value={n.held ? `${n.heldApproved} / ${n.held} · ${fmtPct(n.heldApprovedRate)}` : '—'} />
                <Line label="Video AI cho qua nhưng sau đó bị gỡ" value={fmtNumber(n.passedThenRemoved)} />
                {n.notScanned > 0 && <Line label="Không quét được (chờ duyệt tay)" value={fmtNumber(n.notScanned)} />}
              </div>
              <p className="label mb-2 mt-4">Điểm NSFW cao nhất của mỗi video</p>
              <Histogram buckets={n.histogram} mark={n.config.reviewThreshold} marks={[`≥ ${pct(n.config.reviewThreshold)}: giữ lại`]} />
            </>
          ) : sk(320)}
        </Panel>

        <Panel
          title="Kiểm duyệt bình luận"
          subtitle={c ? `${fmtNumber(c.total)} bình luận trong kỳ · model chấm ${fmtNumber(c.bySource.model)}, bộ lọc từ khoá ${fmtNumber(c.bySource.keyword)}` : ' '}
        >
          {c ? (
            <>
              <div className="grid grid-cols-3 gap-3">
                <Stat value={fmtNumber(c.blocked)} label="Bị chặn lúc đăng" />
                <Stat value={fmtNumber(c.autoHidden)} label="Tự ẩn (không ai xem lại)" />
                <Stat value={c.blocked ? `${c.overturned} · ${fmtPct(c.overturnedRate)}` : fmtNumber(c.overturned)} label="Bị người duyệt đảo lại" tone={c.overturnedRate >= 20 ? 'text-warn' : ''} />
              </div>
              <p className="label mb-2 mt-4">Phân bố điểm vi phạm</p>
              <Histogram
                buckets={c.histogram}
                mark={c.status.reviewThreshold}
                marks={[`≥ ${pct(c.status.reviewThreshold)}: chờ duyệt`, ...(c.status.mode === 'auto' ? [`≥ ${pct(c.status.rejectThreshold)}: ẩn luôn`] : [])]}
              />
            </>
          ) : sk(320)}
        </Panel>

        <Panel title="Lồng tiếng" subtitle={d ? `${fmtNumber(d.total)} yêu cầu · thành công ${fmtPct(d.successRate)} · xử lý trung vị ${fmtSeconds(d.medianSec)}${d.inProgress ? ` · ${d.inProgress} đang chạy` : ''}` : ' '}>
          {d ? (
            d.total ? (
              <>
                <BarList
                  items={d.pairs.slice(0, 8).map((p) => ({ label: `${lang(p.source)} → ${lang(p.target)}`, value: p.total, sub: p.failed ? `${p.failed} lỗi` : undefined }))}
                  color={COLORS.series[0]}
                />
                {d.topErrors.length > 0 && (
                  <p className="mt-4 text-sm text-fg-muted">Lỗi hay gặp: {d.topErrors.map((e) => `${e.reason} (${e.count})`).join(' · ')}</p>
                )}
              </>
            ) : <EmptyNote>Chưa có yêu cầu lồng tiếng nào trong kỳ.</EmptyNote>
          ) : sk(260)}
        </Panel>

        <Panel title="Phụ đề gốc và ngôn ngữ" subtitle="Toàn bộ video đang hiển thị · Whisper đa ngôn ngữ nhận diện, tiếng Việt chuyển sang PhoWhisper">
          {cap ? (
            <>
              <p className="flex flex-wrap items-baseline gap-x-3">
                <span className="tabular text-3xl font-bold">{fmtPct(cap.coverage)}</span>
                <span className="text-sm text-fg-muted">video đã có phụ đề gốc ({fmtNumber(cap.withCaption)}/{fmtNumber(cap.readyVideos)}) · {fmtNumber(cap.noSpeech)} không có lời thoại{cap.failed ? ` · ${cap.failed} lỗi` : ''}{cap.pending ? ` · ${cap.pending} đang chờ` : ''}</span>
              </p>
              {cap.langs.length > 0 && (
                <>
                  <div className="mt-4 flex h-3 overflow-hidden rounded-full bg-surface-3">
                    {cap.langs.slice(0, 4).map((l, i) => <span key={l.lang} style={{ width: `${l.pct}%`, background: COLORS.series[i] }} title={`${lang(l.lang)} ${l.pct}%`} />)}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
                    {cap.langs.slice(0, 4).map((l, i) => (
                      <span key={l.lang} className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: COLORS.series[i] }} />{lang(l.lang)} {fmtPct(l.pct)}</span>
                    ))}
                    {cap.langs.length > 4 && <span>Khác {fmtPct(Math.round(cap.langs.slice(4).reduce((a, l) => a + l.pct, 0) * 10) / 10)}</span>}
                  </div>
                </>
              )}
              <div className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-surface-2/60 px-4 py-3 text-sm">
                <span>{cap.lowConfidence.length} video nhận diện ngôn ngữ kém chắc chắn (dưới {pct(cap.lowConfidenceThreshold)})</span>
                {cap.lowConfidence.length > 0 && <button onClick={() => setShowLow((s) => !s)} className="shrink-0 font-semibold text-brand-text hover:underline">{showLow ? 'Ẩn danh sách' : 'Xem danh sách'}</button>}
              </div>
              {showLow && (
                <ul className="mt-2 max-h-72 divide-y divide-line overflow-auto">
                  {cap.lowConfidence.map((v) => (
                    <li key={v.videoId}>
                      <Link to={`/watch/${v.videoId}`} className="flex items-center gap-3 py-2 text-sm hover:text-brand-text">
                        <Thumb src={v.thumbnailUrl} className="h-10 w-7" />
                        <span className="min-w-0 flex-1"><span className="line-clamp-1 font-semibold">{v.title}</span><span className="text-xs text-fg-subtle">@{v.author}</span></span>
                        <span className="shrink-0 text-xs text-fg-muted">{lang(v.lang)} · {pct(v.langProbability)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : sk(260)}
        </Panel>

        <Panel
          title="Tìm kiếm"
          subtitle={s ? `${fmtNumber(s.total)} lượt tìm trong kỳ · bộ máy ${s.index.engine === 'atlas' ? 'Atlas Search' : 'cơ bản'} · ${fmtNumber(s.index.withVector)}/${fmtNumber(s.index.ready)} video có vector nội dung` : ' '}
          className="lg:col-span-2"
        >
          {s ? (
            s.total ? (
              <>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Stat value={fmtPct(s.noResultRate)} label="Không ra kết quả" tone={s.noResultRate >= 20 ? 'text-warn' : ''} />
                  <Stat value={fmtPct(s.clickRate)} label="Có bấm vào video (trên lượt có kết quả)" />
                  <Stat value={s.avgClickPosition ?? '—'} label="Vị trí trung bình video được bấm" />
                  <Stat value={`${fmtNumber(s.corrected)} · ${fmtNumber(s.semanticHelped)}`} label="Tự sửa lỗi gõ · có kết quả theo ý nghĩa" />
                </div>
                <div className="mt-5 grid gap-6 md:grid-cols-3">
                  {[
                    ['Tìm nhiều nhất', s.topQueries],
                    ['Không ra kết quả nào', s.zeroQueries],
                    ['Có kết quả nhưng không ai bấm', s.noClickQueries],
                  ].map(([title, rows]) => (
                    <div key={title}>
                      <p className="label mb-2">{title}</p>
                      {rows.length ? (
                        <ul className="space-y-1.5 text-sm">
                          {rows.map((r) => (
                            <li key={r.query} className="flex items-baseline justify-between gap-3">
                              <Link to={`/search?q=${encodeURIComponent(r.query)}`} className="truncate hover:text-brand-text">{r.query}</Link>
                              <span className="tabular shrink-0 text-xs text-fg-muted">{r.people} người · {r.searches} lượt</span>
                            </li>
                          ))}
                        </ul>
                      ) : <p className="text-sm text-fg-subtle">Không có</p>}
                    </div>
                  ))}
                </div>
              </>
            ) : <EmptyNote>Chưa có lượt tìm kiếm nào trong kỳ.</EmptyNote>
          ) : sk(220)}
        </Panel>
      </div>
      {data && <p className="mt-6 text-right tabular text-[11px] text-fg-subtle">Cập nhật {new Date(data.generatedAt).toLocaleTimeString('vi-VN')} · làm mới mỗi 2 phút</p>}
    </div>
  );
}
