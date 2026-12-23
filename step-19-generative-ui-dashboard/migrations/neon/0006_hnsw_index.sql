-- Add HNSW indexes for sub-linear ANN search on policy_passages and products.
-- HNSW (Hierarchical Navigable Small World) is faster than the default IVFFlat
-- for most workloads because it does not need a training step.
--
-- m=16, ef_construction=64 are the pgvector defaults and a good starting point.
-- operator class: vector_cosine_ops matches the <=> operator used by search tools.

CREATE INDEX CONCURRENTLY IF NOT EXISTS policy_passages_embedding_hnsw
  ON policy_passages
  USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

CREATE INDEX CONCURRENTLY IF NOT EXISTS products_description_embedding_hnsw
  ON products
  USING hnsw (description_embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);
