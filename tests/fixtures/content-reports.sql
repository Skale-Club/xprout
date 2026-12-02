ALTER TABLE public.tenants ADD COLUMN slug text UNIQUE;
ALTER TABLE public.tenants ADD COLUMN name text;
ALTER TABLE public.chat_messages ADD COLUMN role text NOT NULL DEFAULT 'assistant';
CREATE TABLE public.menus(
  id uuid PRIMARY KEY,tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL,slug text NOT NULL,is_active boolean NOT NULL
);
