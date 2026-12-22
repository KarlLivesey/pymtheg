CREATE TABLE graph_candidates(link TEXT NOT NULL REFERENCES graph_links(id) ON DELETE CASCADE,symbol TEXT NOT NULL REFERENCES graph_symbols(id) ON DELETE CASCADE,kind TEXT NOT NULL,PRIMARY KEY(link,symbol));
CREATE TABLE graph_contexts(path TEXT PRIMARY KEY,body TEXT NOT NULL);
CREATE TABLE graph_files(path TEXT PRIMARY KEY,body TEXT NOT NULL,status TEXT NOT NULL);
CREATE TABLE graph_links(id TEXT PRIMARY KEY,file TEXT NOT NULL REFERENCES graph_files(path) ON DELETE CASCADE,source TEXT REFERENCES graph_symbols(id) ON DELETE CASCADE,target TEXT REFERENCES graph_symbols(id) ON DELETE SET NULL,kind TEXT NOT NULL,body TEXT NOT NULL,module TEXT NOT NULL,origin TEXT NOT NULL,resolution TEXT NOT NULL);
CREATE TABLE graph_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE graph_parse_failures(path TEXT PRIMARY KEY REFERENCES graph_files(path) ON DELETE CASCADE,hash TEXT,module TEXT,version TEXT);
CREATE TABLE graph_symbols(id TEXT PRIMARY KEY,file TEXT NOT NULL REFERENCES graph_files(path) ON DELETE CASCADE,name TEXT NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL);
CREATE INDEX graph_candidate_symbol ON graph_candidates(symbol,kind,link);
CREATE INDEX graph_link_file ON graph_links(file);
CREATE INDEX graph_link_module ON graph_links(module);
CREATE INDEX graph_link_resolution ON graph_links(resolution);
CREATE INDEX graph_link_source ON graph_links(source,kind);
CREATE INDEX graph_link_target ON graph_links(target,kind);
CREATE INDEX graph_symbol_file ON graph_symbols(file,id);
CREATE INDEX graph_symbol_kind ON graph_symbols(kind,id);
CREATE INDEX graph_symbol_kind_file ON graph_symbols(kind,file,id);
CREATE INDEX graph_symbol_name ON graph_symbols(name,id);
CREATE INDEX graph_symbol_name_file ON graph_symbols(name,file,id);
CREATE INDEX graph_symbol_name_kind ON graph_symbols(name,kind,id);
CREATE INDEX graph_symbol_name_kind_file ON graph_symbols(name,kind,file,id);
CREATE TRIGGER graph_candidate_added AFTER INSERT ON graph_candidates BEGIN
          UPDATE graph_links SET resolution='ambiguous' WHERE id=NEW.link AND target IS NULL AND resolution!='ambiguous';
        END;
CREATE TRIGGER graph_candidate_removed AFTER DELETE ON graph_candidates BEGIN
          UPDATE graph_links SET resolution=CASE WHEN target IS NOT NULL THEN 'resolved'
            WHEN EXISTS(SELECT 1 FROM graph_candidates WHERE link=OLD.link) THEN 'ambiguous' ELSE 'unresolved' END
            WHERE id=OLD.link AND resolution IS NOT CASE WHEN target IS NOT NULL THEN 'resolved'
            WHEN EXISTS(SELECT 1 FROM graph_candidates WHERE link=OLD.link) THEN 'ambiguous' ELSE 'unresolved' END;
        END;
CREATE TRIGGER graph_target_changed AFTER UPDATE OF target ON graph_links
        WHEN OLD.target IS NOT NEW.target BEGIN
          UPDATE graph_links SET resolution=CASE WHEN NEW.target IS NOT NULL THEN 'resolved'
            WHEN EXISTS(SELECT 1 FROM graph_candidates WHERE link=NEW.id) THEN 'ambiguous' ELSE 'unresolved' END WHERE id=NEW.id;
        END;

INSERT INTO graph_meta VALUES ('schema','3');
-- The graph of two files (test/graph-library-targets.test.mjs), project p.
INSERT INTO graph_meta VALUES ('project','p');
INSERT INTO graph_files(path,body,status) VALUES ('a.toy','{"path":"a.toy","text":"def main\ncall helper\n","hash":"3d5c7df57e9e56a6e7d731fc3da6a75ee494f952ff4a5cfe7b75adbd4ee5e52e","module":"toy","version":"2+6474972e60ea","result":{"status":"clean","diagnostics":[],"symbols":[{"key":"file","name":"a.toy","identity":"a.toy","kind":"file","range":{"start":0,"end":21}},{"key":"def:0","name":"main","identity":"main","kind":"function","range":{"start":0,"end":8}}],"links":[{"sourceKey":"def:0","kind":"calls","targetName":"helper","range":{"start":9,"end":20}}]}}','clean');
INSERT INTO graph_files(path,body,status) VALUES ('b.toy','{"path":"b.toy","text":"def helper\ncall helper\n","hash":"98c36ca8b9fb0c83eca89316eb9ee9c0d2254d486e6cc8857d26dafb444db142","module":"toy","version":"2+6474972e60ea","result":{"status":"clean","diagnostics":[],"symbols":[{"key":"file","name":"b.toy","identity":"b.toy","kind":"file","range":{"start":0,"end":23}},{"key":"def:0","name":"helper","identity":"helper","kind":"function","range":{"start":0,"end":10}}],"links":[{"sourceKey":"def:0","kind":"calls","targetName":"helper","range":{"start":11,"end":22}}]}}','clean');
INSERT INTO graph_symbols(id,file,name,kind,body) VALUES ('symbol:9ecd7c1eae7e4e606bb3c87832b7ea0ba4827c65b427dbc6b35576e0fc657460','a.toy','a.toy','file','{"key":"file","name":"a.toy","identity":"a.toy","kind":"file","range":{"start":0,"end":21},"id":"symbol:9ecd7c1eae7e4e606bb3c87832b7ea0ba4827c65b427dbc6b35576e0fc657460","ordinal":0,"file":"a.toy","module":"toy","status":"clean"}');
INSERT INTO graph_symbols(id,file,name,kind,body) VALUES ('symbol:0038f834256862622d260535257760e76ef588cf72ba862be02e2341e40286a7','a.toy','main','function','{"key":"def:0","name":"main","identity":"main","kind":"function","range":{"start":0,"end":8},"id":"symbol:0038f834256862622d260535257760e76ef588cf72ba862be02e2341e40286a7","ordinal":0,"file":"a.toy","module":"toy","status":"clean"}');
INSERT INTO graph_symbols(id,file,name,kind,body) VALUES ('symbol:4f4b6c51b4c5b505b40bffb899f81585c4c6c6ec0c709ac33fcf6fba23ba3711','b.toy','b.toy','file','{"key":"file","name":"b.toy","identity":"b.toy","kind":"file","range":{"start":0,"end":23},"id":"symbol:4f4b6c51b4c5b505b40bffb899f81585c4c6c6ec0c709ac33fcf6fba23ba3711","ordinal":0,"file":"b.toy","module":"toy","status":"clean"}');
INSERT INTO graph_symbols(id,file,name,kind,body) VALUES ('symbol:676257a0bed78cd4c27629b2fecfe17c25a707d9745ee825d88b352d4dc31ec3','b.toy','helper','function','{"key":"def:0","name":"helper","identity":"helper","kind":"function","range":{"start":0,"end":10},"id":"symbol:676257a0bed78cd4c27629b2fecfe17c25a707d9745ee825d88b352d4dc31ec3","ordinal":0,"file":"b.toy","module":"toy","status":"clean"}');
INSERT INTO graph_links(id,file,source,target,kind,body,module,origin,resolution) VALUES ('link:90c4ff2a6722eb993a5a941662eab350ff923e3ccf447efd407d2bb8deeb1406','a.toy','symbol:0038f834256862622d260535257760e76ef588cf72ba862be02e2341e40286a7',NULL,'calls','{"sourceKey":"def:0","kind":"calls","targetName":"helper","range":{"start":9,"end":20},"id":"link:90c4ff2a6722eb993a5a941662eab350ff923e3ccf447efd407d2bb8deeb1406","file":"a.toy","module":"toy","origin":"parse","sourceStatus":"clean","targetStatus":null,"candidates":[],"sourceId":"symbol:0038f834256862622d260535257760e76ef588cf72ba862be02e2341e40286a7","targetId":null,"resolution":"unresolved"}','toy','parse','unresolved');
INSERT INTO graph_links(id,file,source,target,kind,body,module,origin,resolution) VALUES ('link:b7ee18d6ab0b747018684ad5a55f3e918df8afad9c83f0dd2cf468747440b0d3','b.toy','symbol:676257a0bed78cd4c27629b2fecfe17c25a707d9745ee825d88b352d4dc31ec3','symbol:676257a0bed78cd4c27629b2fecfe17c25a707d9745ee825d88b352d4dc31ec3','calls','{"sourceKey":"def:0","kind":"calls","targetName":"helper","range":{"start":11,"end":22},"id":"link:b7ee18d6ab0b747018684ad5a55f3e918df8afad9c83f0dd2cf468747440b0d3","file":"b.toy","module":"toy","origin":"parse","sourceStatus":"clean","targetStatus":"clean","candidates":[],"sourceId":"symbol:676257a0bed78cd4c27629b2fecfe17c25a707d9745ee825d88b352d4dc31ec3","targetId":"symbol:676257a0bed78cd4c27629b2fecfe17c25a707d9745ee825d88b352d4dc31ec3","resolution":"resolved"}','toy','parse','resolved');
