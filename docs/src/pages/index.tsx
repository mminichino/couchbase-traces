import Link from '@docusaurus/Link';
import useBaseUrl from '@docusaurus/useBaseUrl';
import Layout from '@theme/Layout';
import type { ReactNode } from 'react';

const FEATURES: Array<{ title: string; text: string }> = [
  {
    title: 'Search and live tail',
    text: 'Lucene and SQL filters, histograms, field sidebar, saved searches, event patterns, and deltas.',
  },
  {
    title: 'Charts and dashboards',
    text: 'Every aggregation and chart type, built on SQL++ against your Couchbase cluster.',
  },
  {
    title: 'Traces and metrics',
    text: 'Span search, waterfalls, service map, and gauge, sum, histogram, and summary metrics.',
  },
  {
    title: 'Session replay and alerts',
    text: 'Replay browser sessions and alert on any query, with webhook delivery.',
  },
  {
    title: 'Runs on Couchbase',
    text: 'Couchbase Server Enterprise 8.x or Capella is the only data store you need.',
  },
  {
    title: 'OpenTelemetry native',
    text: 'Ingest through the OpenTelemetry collector, the Data API, or browser file upload.',
  },
];

export default function Home(): ReactNode {
  return (
    <Layout
      title="Couchbase Traces"
      description="Documentation for Couchbase Traces"
    >
      <header className="hero-cbt">
        <div className="container">
          <img
            className="hero-cbt__logo"
            src={useBaseUrl('/img/brand/logomark.svg')}
            alt="Couchbase Traces logo"
          />
          <h1 className="hero__title">Couchbase Traces</h1>
          <p className="hero__subtitle">
            Logs, traces, metrics, and session replay on Couchbase
          </p>
          <Link className="button button--primary button--lg" to="/docs/">
            Read the documentation
          </Link>
        </div>
      </header>
      <main className="container">
        <div className="feature-grid">
          {FEATURES.map(feature => (
            <section key={feature.title}>
              <h2>{feature.title}</h2>
              <p>{feature.text}</p>
            </section>
          ))}
        </div>
      </main>
    </Layout>
  );
}
