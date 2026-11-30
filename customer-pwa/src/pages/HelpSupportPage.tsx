import { Link } from 'react-router-dom';
import { BackIcon } from '../components/icons';

const SUPPORT_PHONE = '+263772569226';

export function HelpSupportPage() {
  return (
    <main id="main" className="book help-support-page page-stage is-entering">
      <header className="book-header">
        <Link to="/more" className="book-back" aria-label="Back to More"><BackIcon /></Link>
        <h1>Help &amp; Support</h1>
      </header>
      <div className="book-scroll">
        <div className="book-column">
          <section className="help-support-card" aria-label="Support contact">
            <div className="help-support-intro">
              <p className="help-support-number">+263 77 256 9226</p>
              <p className="help-support-subheading">Need help? Call or message us on WhatsApp.</p>
            </div>
            <div className="help-support-actions">
              <a className="help-support-action" href={`tel:${SUPPORT_PHONE}`} aria-label="Call support">
                <span className="help-support-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M6.6 3.5 9 6.8 7.5 9c1.4 3 3.5 5.1 6.5 6.5l2.2-1.5 3.3 2.4-.7 3c-.2.8-1 1.3-1.8 1.2C9.8 19.4 4.6 14.2 3.4 7c-.1-.8.4-1.6 1.2-1.8l2-.7Z" />
                  </svg>
                </span>
                <span>Call</span>
              </a>
              <a className="help-support-action" href={`https://wa.me/${SUPPORT_PHONE.slice(1)}`} aria-label="WhatsApp support">
                <span className="help-support-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24">
                    <path d="M20.5 11.6a8.5 8.5 0 0 1-12.4 7.5L3 20.5l1.4-5A8.5 8.5 0 1 1 20.5 11.6Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M8.2 7.4c-.3-.4-.6-.4-.9-.3-.6.2-1.1.9-1.1 1.7 0 2.4 3.2 5.9 6.1 7.2 1.7.8 3.3.8 4.1 0 .5-.5.7-1.1.6-1.5-.1-.2-.3-.3-.5-.4l-2.1-1c-.3-.1-.5-.1-.7.2l-.8 1c-1.7-.8-3-2.1-3.9-3.8l.9-.9c.2-.2.2-.5.1-.7Z" fill="currentColor" />
                  </svg>
                </span>
                <span>WhatsApp</span>
              </a>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
