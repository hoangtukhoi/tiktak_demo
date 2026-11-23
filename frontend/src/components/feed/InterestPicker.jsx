import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Check } from 'lucide-react';
import Modal from '../common/Modal';
import Button from '../common/Button';
import Spinner from '../common/Spinner';
import { getTopics, saveInterests } from '../../api/video.api';
import { errMsg } from '../../api/axiosClient';

/**
 * Màn hình chào "Bạn thích xem gì?" — chọn chủ đề để feed "Dành cho bạn" gợi ý đúng gu ngay từ đầu.
 * onDone(saved): saved = true khi đã chọn ≥ 1 chủ đề (cần tải lại feed), false khi bỏ qua.
 */
export default function InterestPicker({ open, onDone }) {
  const [topics, setTopics] = useState(null);
  const [picked, setPicked] = useState([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || topics) return;
    getTopics().then(setTopics).catch(() => setTopics([]));
  }, [open, topics]);

  const toggle = (key) => setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key]));

  const submit = async (keys) => {
    setSaving(true);
    try {
      await saveInterests(keys);
      if (keys.length) toast('Đã lưu — bảng tin sẽ gợi ý theo sở thích của bạn');
      onDone(keys.length > 0);
    } catch (e) {
      toast.error(errMsg(e, 'Không lưu được sở thích'));
    } finally {
      setSaving(false);
    }
  };

  const footer = (
    <div className="flex items-center justify-between gap-3">
      <button onClick={() => submit([])} disabled={saving} className="btn-ghost">Bỏ qua</button>
      <Button onClick={() => submit(picked)} loading={saving} disabled={!picked.length}>
        {picked.length ? `Xong (${picked.length})` : 'Chọn ít nhất 1 chủ đề'}
      </Button>
    </div>
  );

  return (
    <Modal open={open} onClose={() => submit([])} title="Bạn thích xem gì?" variant="dialog" width={520} footer={footer}>
      <div className="px-5 py-4">
        <p className="text-sm text-fg-muted">Chọn vài chủ đề để bảng tin hợp gu bạn ngay từ đầu. Bạn xem gì, bảng tin sẽ học theo.</p>
        {!topics ? (
          <div className="grid h-40 place-items-center"><Spinner /></div>
        ) : (
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {topics.map((t) => {
              const on = picked.includes(t.key);
              return (
                <button key={t.key} type="button" onClick={() => toggle(t.key)} aria-pressed={on}
                  className={`relative flex items-center gap-2.5 rounded-lg border px-3 py-3 text-left text-sm font-semibold transition-colors
                    ${on ? 'border-brand bg-brand-soft text-brand-text' : 'border-line hover:bg-surface-2'}`}>
                  <span className="text-xl leading-none" aria-hidden>{t.emoji}</span>
                  <span className="min-w-0 flex-1">{t.name}</span>
                  {on && <Check size={16} strokeWidth={3} className="shrink-0" />}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
