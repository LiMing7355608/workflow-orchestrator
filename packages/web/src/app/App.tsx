import { lazy, useEffect } from 'react';
import {
  Navigate,
  useParams,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell';
import { HomePage } from '../pages/HomePage';
import { NotFoundPage } from '../pages/NotFoundPage';

// Keep the desktop home paint independent of the graph and editing bundles.
const AgentsPage = lazy(() => import('../pages/AgentsPage').then((module) => ({ default: module.AgentsPage })));
const NewRunPage = lazy(() => import('../pages/NewRunPage').then((module) => ({ default: module.NewRunPage })));
const RunDetailPage = lazy(() => import('../pages/RunDetailPage').then((module) => ({ default: module.RunDetailPage })));
const RecoveryWorkbenchPage = lazy(() => import('../pages/RecoveryWorkbenchPage').then((module) => ({ default: module.RecoveryWorkbenchPage })));
const RunComparisonPage = lazy(() => import('../pages/RunComparisonPage').then((module) => ({ default: module.RunComparisonPage })));
const RunRecordsPage = lazy(() => import('../pages/RunRecordsPage').then((module) => ({ default: module.RunRecordsPage })));
const MeetingsPage = lazy(() => import('../pages/MeetingsPage').then((module) => ({ default: module.MeetingsPage })));
const ModelSettingsPage = lazy(() => import('../pages/ModelSettingsPage').then((module) => ({ default: module.ModelSettingsPage })));
const AppPreviewPage = lazy(() => import('../pages/AppPreviewPage').then((module) => ({ default: module.AppPreviewPage })));
const ProjectDocumentsPage = lazy(() => import('../pages/ProjectDocumentsPage').then((module) => ({ default: module.ProjectDocumentsPage })));
const ProposalCenterPage = lazy(() => import('../pages/ProposalCenterPage').then((module) => ({ default: module.ProposalCenterPage })));

// Old links remain pinned to the exact task. Never turn a source link into an application launch.
function LegacyPreview() {
  const { runId, nodeId } = useParams();
  const params = new URLSearchParams(useLocation().search);
  if (runId && nodeId) {
    params.set('runId', runId);
    params.set('nodeId', nodeId);
    params.set('files', '1');
  }
  return <Navigate replace to={{ pathname: '/preview', search: params.toString() }} />;
}

function ScrollToTop() {
  const { pathname, hash } = useLocation();

  useEffect(() => {
    if (!hash) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [pathname, hash]);

  return null;
}

export default function App() {
  return (
    <>
      <ScrollToTop />
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<HomePage />} />
          <Route path="new" element={<NewRunPage />} />
          <Route path="runs" element={<RunRecordsPage />} />
          <Route path="runs/:runId" element={<RunDetailPage />} />
          <Route path="runs/:runId/compare" element={<RunComparisonPage />} />
          <Route path="runs/:runId/recovery" element={<RecoveryWorkbenchPage />} />
          <Route path="agents" element={<AgentsPage />} />
          <Route path="meetings/:meetingId?" element={<MeetingsPage />} />
          <Route path="documents" element={<ProjectDocumentsPage />} />
          <Route path="proposals" element={<ProposalCenterPage />} />
          <Route path="preview" element={<AppPreviewPage />} />
          <Route path="deliveries" element={<LegacyPreview />} />
          <Route path="deliveries/:runId/:nodeId" element={<LegacyPreview />} />
          <Route path="settings" element={<ModelSettingsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </>
  );
}
