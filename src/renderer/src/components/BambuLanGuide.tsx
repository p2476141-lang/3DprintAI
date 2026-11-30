import type { JSX } from 'react'
import { AlertTriangle, ExternalLink, KeyRound, Wifi } from 'lucide-react'
import photoSettings from '../assets/bambu-lan/photo-5-crop.jpg'
import photoConfirm from '../assets/bambu-lan/photo-4-crop.jpg'
import photoAccount from '../assets/bambu-lan/photo-2-crop.jpg'

const WIKI_URL = 'https://wiki.bambulab.com/en/general/manual/lan-mode'

export function BambuLanGuide({ compact = false }: { compact?: boolean }): JSX.Element {
  return (
    <details className={`bambu-lan-guide${compact ? ' compact' : ''}`} open={!compact}>
      <summary className="bambu-lan-summary">
        <span className="bambu-lan-summary-icon"><Wifi size={16} /></span>
        <span>
          <strong>Bambu Lab: включите «Только локальная сеть» и «Режим разработчика»</strong>
          <small>Без этого принтер виден в программе, но отклоняет запуск печати (HMS 0500_0500_0001_0007).</small>
        </span>
      </summary>
      <div className="bambu-lan-body">
        <div className="bambu-lan-steps">
          <div className="bambu-lan-step">
            <span className="bambu-lan-step-num">1</span>
            <div><strong>На экране принтера</strong><p>Откройте «Настройки» → «Сеть» → «Только локальная».</p></div>
          </div>
          <div className="bambu-lan-step">
            <span className="bambu-lan-step-num">2</span>
            <div><strong>Включите оба переключателя</strong><p>«Только локальная сеть» и «Режим разработчика». Код доступа и IP появятся на этом же экране.</p></div>
          </div>
          <div className="bambu-lan-step">
            <span className="bambu-lan-step-num">3</span>
            <div><strong>Подтвердите предупреждение</strong><p>Поставьте галочку и нажмите «Включить». Аккаунт Bambu при этом отключается — это нормально для LAN-режима.</p></div>
          </div>
          <div className="bambu-lan-step">
            <span className="bambu-lan-step-num">4</span>
            <div><strong>Вернитесь в программу</strong><p>Нажмите «Найти принтер» или «Добавить вручную», укажите IP и код доступа, затем «Подключить».</p></div>
          </div>
        </div>
        <div className="bambu-lan-photos">
          <figure><img src={photoSettings} alt="Экран Bambu Lab: Только локальная сеть и Режим разработчика" /><figcaption>Оба переключателя включены, код доступа и IP видны</figcaption></figure>
          <figure><img src={photoConfirm} alt="Экран Bambu Lab: подтверждение важного сообщения" /><figcaption>Подтвердите «Важное сообщение» и нажмите «Включить»</figcaption></figure>
          <figure><img src={photoAccount} alt="Экран Bambu Lab: аккаунт отключается в локальном режиме" /><figcaption>В локальном режиме аккаунт не используется</figcaption></figure>
        </div>
        <div className="bambu-lan-note">
          <AlertTriangle size={15} />
          <span>После включения LAN-режима Bambu Handy и облачные функции могут не работать. Это ожидаемо: принтер управляется локально.</span>
          <a href={WIKI_URL} target="_blank" rel="noreferrer"><ExternalLink size={13} /> Официальная инструкция Bambu</a>
        </div>
        <div className="bambu-lan-code"><KeyRound size={14} /><span>Код доступа — не пароль Bambu. Его показывает только экран принтера в LAN-режиме.</span></div>
      </div>
    </details>
  )
}
