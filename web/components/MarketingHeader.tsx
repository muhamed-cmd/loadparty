import { useEffect, useState } from 'react';
import { useAuth } from '../lib/auth';
import { GITHUB_REPO } from '../lib/constants';
import { Link, usePathname } from '../lib/router';
import { ArrowRight, GitHub, Menu, X } from './Icons';
import { Wordmark } from './Logo';
import { Button } from './ui';

export function MarketingHeader() {
  const { user } = useAuth();
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const cleanPath = (pathname.split('?')[0] || '/').replace(/\/+$/, '') || '/';
  const onLanding = cleanPath === '/';

  useEffect(() => setMenuOpen(false), [pathname]);

  // In-page anchors resolve directly on the landing page; elsewhere route via SPA Link to `/#<id>`.
  const closeMenu = () => setMenuOpen(false);

  return (
    <header className="site-header">
      <div className="site-header-in">
        <Link to="/" className="brand" aria-label="LoadParty home">
          <Wordmark />
        </Link>

        <nav className="nav-links" aria-label="Primary">
          {onLanding ? <a href="#how-it-works">How it works</a> : <Link to="/#how-it-works">How it works</Link>}
          {onLanding ? <a href="#ip-modes">Traffic sources</a> : <Link to="/#ip-modes">Traffic sources</Link>}
          <Link to="/pricing">Capabilities</Link>
          <a href={GITHUB_REPO} target="_blank" rel="noopener noreferrer">
            GitHub <span className="nav-ext">↗</span>
          </a>
        </nav>

        <div className="header-cta">
          {user ? (
            <Button to="/app" variant="primary" size="md" icon={<ArrowRight size={15} />}>
              Dashboard
            </Button>
          ) : (
            <>
              <Button to="/login" variant="ghost" size="md">
                Sign in
              </Button>
              <Button to="/app" variant="primary" size="md" icon={<ArrowRight size={15} />}>
                Open workspace
              </Button>
            </>
          )}
          <button
            type="button"
            className="icon-btn menu-toggle"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
          >
            {menuOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
      </div>

      {menuOpen ? (
        <div className="mobile-menu">
          {onLanding ? (
            <a href="#how-it-works" onClick={closeMenu}>
              How it works
            </a>
          ) : (
            <Link to="/#how-it-works" onClick={closeMenu}>
              How it works
            </Link>
          )}
          {onLanding ? (
            <a href="#ip-modes" onClick={closeMenu}>
              Traffic sources
            </a>
          ) : (
            <Link to="/#ip-modes" onClick={closeMenu}>
              Traffic sources
            </Link>
          )}
          <Link to="/pricing" onClick={closeMenu}>
            Capabilities
          </Link>
          <a href={GITHUB_REPO} target="_blank" rel="noopener noreferrer" onClick={closeMenu}>
            GitHub
          </a>
          <div className="mobile-menu-cta">
            {user ? (
              <Button to="/app" variant="primary" block>
                Dashboard
              </Button>
            ) : (
              <>
                <Button to="/login" variant="ghost" block>
                  Sign in
                </Button>
                <Button to="/app" variant="primary" block icon={<ArrowRight size={15} />}>
                  Open workspace
                </Button>
              </>
            )}
          </div>
        </div>
      ) : null}
    </header>
  );
}

export function SiteFooter() {
  const pathname = usePathname();
  const cleanPath = (pathname.split('?')[0] || '/').replace(/\/+$/, '') || '/';
  const onLanding = cleanPath === '/';
  return (
    <footer className="footer">
      <div className="footer-in">
        <div className="footer-brand">
          <Wordmark />
          <p className="footer-tagline">
            Open-source browser load testing for sites you control.
          </p>
        </div>
        <div className="footer-cols">
          <div className="footer-col">
            <h3 className="footer-h">Product</h3>
            <Link to="/">Home</Link>
            <Link to="/pricing">Capabilities</Link>
            <a href="/sample">Sample report</a>
          </div>
          <div className="footer-col">
            <h3 className="footer-h">Open source</h3>
            <a href={GITHUB_REPO} target="_blank" rel="noopener noreferrer">
              GitHub <GitHub size={13} />
            </a>
            <a href={GITHUB_REPO + '#readme'} target="_blank" rel="noopener noreferrer">
              Self-host
            </a>
            <a href={GITHUB_REPO + '/blob/main/LICENSE'} target="_blank" rel="noopener noreferrer">
              Apache-2.0
            </a>
          </div>
          <div className="footer-col">
            <h3 className="footer-h">Trust & safety</h3>
            {onLanding ? <a href="#safety">Safety</a> : <Link to="/#safety">Safety</Link>}
            <a href={GITHUB_REPO + '/blob/main/SECURITY.md'} target="_blank" rel="noopener noreferrer">
              Security
            </a>
            <a href={GITHUB_REPO + '/blob/main/CODE_OF_CONDUCT.md'} target="_blank" rel="noopener noreferrer">
              Code of conduct
            </a>
          </div>
        </div>
      </div>
      <div className="footer-legal">
        <span>© {new Date().getFullYear()} LoadParty · Apache-2.0 · Open source</span>
        <span className="footer-mono">Only test sites you own or are authorized to test.</span>
      </div>
    </footer>
  );
}
