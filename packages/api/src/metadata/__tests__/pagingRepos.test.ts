import { createMemoryStore } from '@/metadata/testing/memoryStore';
import { describePagingRepos } from '@/metadata/testing/pagingContract';

describePagingRepos('memory', async () => createMemoryStore());
