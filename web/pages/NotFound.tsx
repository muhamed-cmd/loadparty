import { ArrowLeft, ArrowRight } from '../components/Icons';
import { MarketingHeader } from '../components/MarketingHeader';
import { Button } from '../components/ui';

export default function NotFound() {
  return (
    <div className="page page-landing">
      <MarketingHeader />
      <main>
        <section className="section">
          <div className="notfound">
            <p className="notfound-code">404</p>
            <h1 className="notfound-title">That page didn't survive launch day.</h1>
            <p className="notfound-sub">
              The URL you're looking for doesn't exist (or was never load-tested).
            </p>
            <div className="notfound-actions">
              <Button to="/" variant="primary" size="md" icon={<ArrowLeft size={15} />}>
                Back home
              </Button>
              <a href="/sample" className="btn btn-secondary btn-md">
                See the sample report <ArrowRight size={15} />
              </a>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
