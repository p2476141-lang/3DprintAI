import { AlertCircle, CheckCircle2, CircleHelp, FlaskConical, Image as ImageIcon, Lightbulb, ScanSearch, Sparkles, Wrench } from 'lucide-react'
import type { VisionReport } from '../../../shared/types'

export function VisionReportCard({ report }: { report: VisionReport }) {
  return (
    <section className="vision-card">
      <div className="vision-head">
        <span className="vision-icon"><ScanSearch size={17} /></span>
        <div>
          <strong>Анализ фотографий</strong>
          <span>{report.provider} · {report.model}</span>
        </div>
        <span className="vision-photo-count"><ImageIcon size={13} /> {report.photoIds.length}</span>
      </div>
      <p className="vision-summary">{report.summary}</p>

      {report.subject === 'equipment' && (
        <div className="vision-equipment-summary">
          <span className="vision-label"><Wrench size={14} /> Фото оборудования</span>
          <div><small>Узел</small><strong>{report.equipmentNode ?? 'не определён однозначно'}</strong></div>
          {report.visibleCondition && report.visibleCondition.length > 0 && (
            <ul>{report.visibleCondition.map((item, index) => <li key={index}>{item}</li>)}</ul>
          )}
          <p>Внутренний дефект по фотографии не подтверждается; это только видимые признаки.</p>
        </div>
      )}

      {report.materialRecognition?.present && (
        <div className="vision-material">
          <span className="vision-label"><FlaskConical size={14} /> Распознавание материала</span>
          <div className="vision-material-grid">
            <span><small>Производитель</small><strong>{report.materialRecognition.manufacturer ?? 'не прочитан'}</strong></span>
            <span><small>Тип</small><strong>{report.materialRecognition.materialType ?? 'не прочитан'}</strong></span>
            <span><small>Марка</small><strong>{report.materialRecognition.productLine ?? 'не прочитана'}</strong></span>
            <span><small>Цвет</small><strong>{report.materialRecognition.color ?? 'не указан'}</strong></span>
          </div>
          {report.materialRecognition.evidence && <p className="vision-evidence">На фото: {report.materialRecognition.evidence}</p>}
          {report.materialRecognition.uncertainFields.length > 0 && (
            <p className="vision-uncertain">Не удалось прочитать: {report.materialRecognition.uncertainFields.join(', ')}. Нужно уточнение.</p>
          )}
        </div>
      )}

      {report.findings.length > 0 ? (
        <div className="vision-findings">
          {report.findings.map((finding) => (
            <article className={`vision-finding ${finding.confirmed ? 'confirmed' : 'possible'} severity-${finding.severity}`} key={finding.id}>
              <div className="vision-finding-head">
                <span className="vision-finding-icon">
                  {finding.confirmed ? <CheckCircle2 size={15} /> : <CircleHelp size={15} />}
                </span>
                <div>
                  <strong>{finding.title}</strong>
                  <span className="vision-finding-meta">
                    {finding.confirmed ? 'Подтверждённое наблюдение' : 'Предположение'} · уверенность {confidenceRu(finding.confidence)}
                    {finding.photoIndex ? ` · фото ${finding.photoIndex}` : ''}
                  </span>
                </div>
                <span className={`vision-severity ${finding.severity}`}>{severityRu(finding.severity)}</span>
              </div>
              {finding.location && <p className="vision-location">Место: {finding.location}</p>}
              <p className="vision-evidence">Видно: {finding.visibleEvidence}</p>
              {finding.probableCauses.length > 0 && (
                <div className="vision-list-block">
                  <span><Lightbulb size={13} /> Вероятные причины (не доказаны)</span>
                  <ul>{finding.probableCauses.map((item, index) => <li key={index}>{item}</li>)}</ul>
                </div>
              )}
              {finding.recommendations.length > 0 && (
                <div className="vision-list-block recommend">
                  <span><Sparkles size={13} /> Что проверить / изменить</span>
                  <ul>{finding.recommendations.map((item, index) => <li key={index}>{item}</li>)}</ul>
                </div>
              )}
            </article>
          ))}
        </div>
      ) : (
        <div className="vision-empty"><CheckCircle2 size={16} /> Явных дефектов на фотографиях не описано.</div>
      )}

      {report.assumptions.length > 0 && (
        <div className="vision-block">
          <span className="vision-label"><AlertCircle size={14} /> Отдельно: предположения</span>
          <ul>{report.assumptions.map((item, index) => <li key={index}>{item}</li>)}</ul>
        </div>
      )}

      {(report.modelComparison.used || report.modelComparison.summary) && (
        <div className="vision-block">
          <span className="vision-label"><ScanSearch size={14} /> Сопоставление с моделью</span>
          <p>{report.modelComparison.summary ?? (report.modelComparison.used ? 'Использованы эталонные проекции модели.' : 'Сопоставление недоступно.')}</p>
          {report.modelComparison.notes.length > 0 && <ul>{report.modelComparison.notes.map((item, index) => <li key={index}>{item}</li>)}</ul>}
        </div>
      )}

      {report.notVisible.length > 0 && (
        <div className="vision-block muted">
          <span className="vision-label">Что нельзя оценить по этим фото</span>
          <ul>{report.notVisible.map((item, index) => <li key={index}>{item}</li>)}</ul>
        </div>
      )}
      {report.needs.length > 0 && (
        <div className="vision-needs">
          <span>Нужно для уточнения:</span> {report.needs.join('; ')}
        </div>
      )}
      {report.limitations.length > 0 && <p className="vision-limits">{report.limitations[0]}</p>}
    </section>
  )
}

function confidenceRu(value: 'low' | 'medium' | 'high'): string {
  return value === 'high' ? 'высокая' : value === 'medium' ? 'средняя' : 'низкая'
}

function severityRu(value: 'info' | 'warning' | 'serious'): string {
  return value === 'serious' ? 'важно' : value === 'warning' ? 'влияет' : 'инфо'
}