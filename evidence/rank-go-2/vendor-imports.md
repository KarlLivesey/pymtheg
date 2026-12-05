# Go vendor mode: imports resolve to vendor/<path>

Rule: a module whose `go` directive is 1.14 or later and which has a
`vendor/modules.txt` builds in vendor mode. Go loads every package outside
the main module from `vendor/<import path>` when modules.txt lists it (for
vendored code too) and fails the import otherwise. Checked with Go 1.27.4
`go list -deps` on the test fixture: with `go 1.22`, `example.com/dep` and
`example.com/dep/inner` load from `vendor/`; with `go 1.13` there is no
vendor mode.

Level 2 on main `93ee013d` (source-only, `scripts/sweep/run.mjs --local-build`,
`evidence/rank-go-2/scan.mjs`), the two Go pins of `sweep/repos-120.json` with
a `vendor/modules.txt`:

| Pin | Before | After |
| --- | ---: | ---: |
| distribution/distribution | 769,584 / 905,747 = 84.97% | 894,907 / 906,781 = 98.69% |
| google/go-containerregistry | 305,819 / 321,388 = 95.16% | 319,146 / 321,524 = 99.26% |

Across the 40 Go pins that is +138,650 Level 2 links (+2.4 points). The only
new links are `implements` pairs (+1,034 and +136) whose type or interface is
in a vendored package now reached through its import; every other link kind
has the same count. No link resolved on main changed target. Three resolved
`implements` links became unresolved: `aws.Context` in vendored aws-sdk-go is
declared once per build alternative (`go1.9` alias, `!go1.9` interface), so
the method signatures' identity is no longer provable and the pairs are
withheld.

Wrong-link check: 30 newly resolved sites per pin at a fixed seed
(`compare.mjs`), each checked against the pinned source: the qualifier's
import (aliases included) names the vendored package and the target is
declared there. All 60 are right.

### distribution/distribution

Outcomes before {"library":137422,"resolved":631653,"unresolved":135888}, after {"library":139503,"resolved":754565,"unresolved":11545}; newly resolved 122915; previously resolved links changed: 3.

| Site | Code | Target | Check |
| --- | --- | --- | --- |
| vendor/github.com/envoyproxy/go-control-plane/envoy/config/cluster/v3/cluster_vtproto.pb.go:362 | `i = protohelpers.EncodeVarint(dAtA, i, uint64(m.MetadataFallbackPolicy))` | vendor/github.com/planetscale/vtprotobuf/protohelpers/protohelpers.go:22 EncodeVarint | import binds the vendored package; target declared there |
| vendor/github.com/alicebob/miniredis/v2/cmd_generic.go:531 | `func (m *Miniredis) cmdRename(c *server.Peer, cmd string, args []string) {` | vendor/github.com/alicebob/miniredis/v2/server/server.go:248 Peer | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.37.0/attribute_group.go:11844 | `return ProcessInteractiveKey.Bool(val)` | vendor/go.opentelemetry.io/otel/attribute/key.go:14 (Key).Bool | import binds the vendored package; target declared there |
| vendor/cloud.google.com/go/storage/internal/apiv2/storagepb/storage.pb.go:838 | `ms := protoimpl.X.MessageStateOf(protoimpl.Pointer(x))` | vendor/google.golang.org/protobuf/runtime/protoimpl/impl.go:42 Pointer | import binds the vendored package; target declared there |
| vendor/github.com/envoyproxy/go-control-plane/envoy/service/status/v3/csds_vtproto.pb.go:554 | `encoded, err := proto.Marshal(m.Node)` | vendor/google.golang.org/protobuf/proto/encode.go:105 Marshal | import binds the vendored package; target declared there |
| vendor/github.com/aws/aws-sdk-go/service/s3/endpoint.go:188 | `req.ClientInfo.PartitionID, aws.StringValue(req.Config.Region), nil)` | vendor/github.com/aws/aws-sdk-go/aws/request/request.go:49 Request.ClientInfo | import binds the vendored package; target declared there |
| vendor/github.com/prometheus/client_golang/prometheus/registry.go:1011 | `func (r *MultiTRegistry) Gather() (mfs []*dto.MetricFamily, done func(), err err` | vendor/github.com/prometheus/client_model/go/metrics.pb.go:926 MetricFamily | import binds the vendored package; target declared there |
| vendor/github.com/google/s2a-go/internal/proto/v2/s2a_go_proto/s2a.pb.go:1249 | `func (x *SessionReq) GetLocalIdentity() *common_go_proto.Identity {` | vendor/github.com/google/s2a-go/internal/proto/v2/common_go_proto/common.pb.go:259 Identity | import binds the vendored package; target declared there |
| vendor/google.golang.org/protobuf/internal/encoding/tag/tag.go:162 | `case protoreflect.GroupKind:` | vendor/google.golang.org/protobuf/reflect/protoreflect/proto.go:271 GroupKind | import binds the vendored package; target declared there |
| vendor/google.golang.org/grpc/internal/transport/http_util.go:60 | `http2.ErrCodeStreamClosed:       codes.Internal,` | vendor/google.golang.org/grpc/codes/codes.go:174 Internal | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.41.0/attribute_group.go:7265 | `return GenAIResponseModelKey.String(val)` | vendor/go.opentelemetry.io/otel/attribute/key.go:126 (Key).String | import binds the vendored package; target declared there |
| vendor/golang.org/x/crypto/acme/autocert/autocert.go:807 | `cert, err := client.TLSALPN01ChallengeCert(chal.Token, domain)` | vendor/golang.org/x/crypto/acme/acme.go:609 (*Client).TLSALPN01ChallengeCert | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.43.0/attribute_group.go:4723 | `EnduserPseudoIDKey = attribute.Key("enduser.pseudo.id")` | vendor/go.opentelemetry.io/otel/attribute/key.go:8 Key | import binds the vendored package; target declared there |
| vendor/github.com/envoyproxy/go-control-plane/envoy/extensions/transport_sockets/tls/v3/common.pb.go:825 | `state protoimpl.MessageState `protogen:"open.v1"`` | vendor/google.golang.org/protobuf/runtime/protoimpl/impl.go:35 MessageState | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.43.0/otelconv/metric.go:2700 | `return SDKProcessorSpanQueueCapacity{noop.Int64ObservableUpDownCounter{}}, err` | vendor/go.opentelemetry.io/otel/metric/noop/noop.go:297 Int64ObservableUpDownCounter | import binds the vendored package; target declared there |
| vendor/google.golang.org/api/storage/v1/storage-gen.go:11704 | `body, err := googleapi.WithoutDataWrapper.JSONBuffer(c.object2)` | vendor/google.golang.org/api/googleapi/googleapi.go:233 WithoutDataWrapper | import binds the vendored package; target declared there |
| registry/storage/driver/testsuites/testsuites.go:686 | `suite.Require().Error(err)` | vendor/github.com/stretchr/testify/require/require_forward.go:248 (*Assertions).Error | import binds the vendored package; target declared there |
| vendor/github.com/aws/aws-sdk-go/service/s3/waiters.go:46 | `Matcher:  request.StatusWaiterMatch,` | vendor/github.com/aws/aws-sdk-go/aws/request/waiter.go:130 StatusWaiterMatch | import binds the vendored package; target declared there |
| vendor/google.golang.org/grpc/internal/xds/xdsclient/xdslbregistry/converter/converter.go:34 | `"google.golang.org/grpc/balancer/roundrobin"` | vendor/google.golang.org/grpc/balancer/roundrobin/roundrobin.go:22 roundrobin | import binds the vendored package; target declared there |
| vendor/cloud.google.com/go/monitoring/apiv3/v2/monitoringpb/common.pb.go:709 | `type TimeInterval struct {` | vendor/google.golang.org/protobuf/reflect/protoreflect/proto.go:148 ProtoMessage | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.41.0/attribute_group.go:15224 | `SystemPagingFaultTypeMajor = SystemPagingFaultTypeKey.String("major")` | vendor/go.opentelemetry.io/otel/attribute/key.go:126 (Key).String | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.40.0/attribute_group.go:15677 | `func TLSServerNotBefore(val string) attribute.KeyValue {` | vendor/go.opentelemetry.io/otel/attribute/kv.go:11 KeyValue | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.37.0/attribute_group.go:7299 | `return HostIDKey.String(val)` | vendor/go.opentelemetry.io/otel/attribute/key.go:126 (Key).String | import binds the vendored package; target declared there |
| vendor/google.golang.org/grpc/internal/binarylog/method_logger.go:320 | `ret.Logger = binlogpb.GrpcLogEntry_LOGGER_CLIENT` | vendor/google.golang.org/grpc/binarylog/grpc_binarylog_v1/binarylog.pb.go:134 GrpcLogEntry_LOGGER_CLIENT | import binds the vendored package; target declared there |
| vendor/github.com/envoyproxy/go-control-plane/envoy/admin/v3/config_dump_shared_vtproto.pb.go:1554 | `n += 1 + l + protohelpers.SizeOfVarint(uint64(l))` | vendor/github.com/planetscale/vtprotobuf/protohelpers/protohelpers.go:35 SizeOfVarint | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.43.0/error_type.go:13 | `"go.opentelemetry.io/otel/attribute"` | vendor/go.opentelemetry.io/otel/attribute/doc.go:5 attribute | import binds the vendored package; target declared there |
| vendor/github.com/envoyproxy/go-control-plane/envoy/config/trace/v3/xray_vtproto.pb.go:10 | `protohelpers "github.com/planetscale/vtprotobuf/protohelpers"` | vendor/github.com/planetscale/vtprotobuf/protohelpers/protohelpers.go:3 protohelpers | import binds the vendored package; target declared there |
| vendor/google.golang.org/grpc/internal/xds/xdsclient/xdsresource/unmarshal_cds.go:446 | `case *v3tlspb.CommonTlsContext_CombinedValidationContext:` | vendor/github.com/envoyproxy/go-control-plane/envoy/extensions/transport_sockets/tls/v3/tls.pb.go:731 CommonTlsContext_CombinedValidationContext | import binds the vendored package; target declared there |
| vendor/github.com/alicebob/miniredis/v2/cmd_stream.go:1115 | `c.WriteLen(2)` | vendor/github.com/alicebob/miniredis/v2/server/server.go:333 (*Peer).WriteLen | import binds the vendored package; target declared there |
| vendor/github.com/envoyproxy/go-control-plane/envoy/extensions/transport_sockets/tls/v3/tls.pb.go:264 | `unknownFields       protoimpl.UnknownFields` | vendor/google.golang.org/protobuf/runtime/protoimpl/impl.go:38 UnknownFields | import binds the vendored package; target declared there |

### google/go-containerregistry

Outcomes before {"library":52558,"resolved":253086,"unresolved":15477}, after {"library":52646,"resolved":266217,"unresolved":2286}; newly resolved 13131; previously resolved links changed: 0.

| Site | Code | Target | Check |
| --- | --- | --- | --- |
| vendor/github.com/moby/moby/client/system_disk_usage.go:254 | `reclaimable := img.Size - img.SharedSize` | vendor/github.com/moby/moby/api/types/image/summary.go:89 Summary.SharedSize | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/internal/global/instruments.go:50 | `type afUpDownCounter struct {` | vendor/go.opentelemetry.io/otel/metric/asyncfloat64.go:17 Float64Observable | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.37.0/attribute_group.go:2477 | `return ClientAddressKey.String(val)` | vendor/go.opentelemetry.io/otel/attribute/key.go:102 (Key).String | import binds the vendored package; target declared there |
| vendor/github.com/spf13/cobra/doc/man_docs.go:237 | `seealso := fmt.Sprintf("**%s-%s(%s)**", dashCommandName, c.Name(), header.Sectio` | vendor/github.com/spf13/cobra/command.go:1541 (*Command).Name | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.20.0/resource.go:742 | `DeviceModelIdentifierKey = attribute.Key("device.model.identifier")` | vendor/go.opentelemetry.io/otel/attribute/key.go:8 Key | import binds the vendored package; target declared there |
| vendor/github.com/go-logr/stdr/stdr.go:48 | `func New(std StdLogger) logr.Logger {` | vendor/github.com/go-logr/logr/logr.go:249 Logger | import binds the vendored package; target declared there |
| vendor/github.com/spf13/cobra/flag_groups.go:93 | `flags.VisitAll(func(pflag *flag.Flag) {` | vendor/github.com/spf13/pflag/flag.go:304 (*FlagSet).VisitAll | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.39.0/attribute_group.go:6102 | `func GCPGCEInstanceName(val string) attribute.KeyValue {` | vendor/go.opentelemetry.io/otel/attribute/kv.go:11 KeyValue | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.20.0/trace.go:410 | `DBSystemSqlite = DBSystemKey.String("sqlite")` | vendor/go.opentelemetry.io/otel/attribute/key.go:102 (Key).String | import binds the vendored package; target declared there |
| vendor/github.com/Microsoft/go-winio/pipe.go:474 | `if err != windows.ERROR_NO_DATA { //nolint:errorlint // err is Errno` | vendor/golang.org/x/sys/windows/zerrors_windows.go:333 ERROR_NO_DATA | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.26.0/attribute_group.go:2196 | `DBCassandraConsistencyLevelLocalQuorum = DBCassandraConsistencyLevelKey.String("` | vendor/go.opentelemetry.io/otel/attribute/key.go:102 (Key).String | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.26.0/attribute_group.go:3702 | `return GenAiRequestTopPKey.Float64(val)` | vendor/go.opentelemetry.io/otel/attribute/key.go:80 (Key).Float64 | import binds the vendored package; target declared there |
| vendor/github.com/go-logr/logr/funcr/slogsink.go:26 | `"github.com/go-logr/logr"` | vendor/github.com/go-logr/logr/context.go:17 logr | import binds the vendored package; target declared there |
| vendor/github.com/klauspost/compress/zstd/blockenc.go:369 | `out, reUsed, err = huff0.Compress1X(lits, b.litEnc)` | vendor/github.com/klauspost/compress/huff0/compress.go:14 Compress1X | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.39.0/attribute_group.go:12312 | `OTelStatusCodeOk = OTelStatusCodeKey.String("OK")` | vendor/go.opentelemetry.io/otel/attribute/key.go:102 (Key).String | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.26.0/attribute_group.go:3184 | `return FaaSCronKey.String(val)` | vendor/go.opentelemetry.io/otel/attribute/key.go:102 (Key).String | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/baggage/baggage.go:443 | `b[m.key] = baggage.Item{` | vendor/go.opentelemetry.io/otel/internal/baggage/baggage.go:20 Item | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/trace/noop/noop.go:100 | `func (Span) RecordError(error, ...trace.EventOption) {}` | vendor/go.opentelemetry.io/otel/trace/config.go:179 EventOption | import binds the vendored package; target declared there |
| pkg/v1/google/auth.go:27 | `"golang.org/x/oauth2"` | vendor/golang.org/x/oauth2/deviceauth.go:1 oauth2 | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.39.0/attribute_group.go:14421 | `return TestSuiteNameKey.String(val)` | vendor/go.opentelemetry.io/otel/attribute/key.go:102 (Key).String | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/internal/global/instruments.go:215 | `var _ metric.Float64Counter = (*sfCounter)(nil)` | vendor/go.opentelemetry.io/otel/metric/syncfloat64.go:17 Float64Counter | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.20.0/attribute_group.go:821 | `func MessagingSourceTemporary(val bool) attribute.KeyValue {` | vendor/go.opentelemetry.io/otel/attribute/kv.go:11 KeyValue | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.20.0/trace.go:2158 | `return AWSS3BucketKey.String(val)` | vendor/go.opentelemetry.io/otel/attribute/key.go:102 (Key).String | import binds the vendored package; target declared there |
| vendor/github.com/moby/moby/client/service_create.go:59 | `options.Spec.TaskTemplate.ContainerSpec.Image = taggedImg` | vendor/github.com/moby/moby/api/types/swarm/task.go:76 TaskSpec.ContainerSpec | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.26.0/attribute_group.go:8782 | `func URLExtension(val string) attribute.KeyValue {` | vendor/go.opentelemetry.io/otel/attribute/kv.go:11 KeyValue | import binds the vendored package; target declared there |
| vendor/github.com/moby/moby/client/plugin_list.go:32 | `var plugins plugin.ListResponse` | vendor/github.com/moby/moby/api/types/plugin/plugin_responses.go:4 ListResponse | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.39.0/attribute_group.go:10455 | `MessagingDestinationPartitionIDKey = attribute.Key("messaging.destination.partit` | vendor/go.opentelemetry.io/otel/attribute/key.go:8 Key | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.37.0/attribute_group.go:7565 | `return HTTPRequestResendCountKey.Int(val)` | vendor/go.opentelemetry.io/otel/attribute/key.go:36 (Key).Int | import binds the vendored package; target declared there |
| vendor/go.opentelemetry.io/otel/semconv/v1.26.0/attribute_group.go:4203 | `HTTPRequestMethodKey = attribute.Key("http.request.method")` | vendor/go.opentelemetry.io/otel/attribute/key.go:8 Key | import binds the vendored package; target declared there |
| vendor/github.com/cpuguy83/go-md2man/v2/md2man/roff.go:157 | `if node.Prev.Type == blackfriday.List && node.Prev.ListFlags&blackfriday.ListTyp` | vendor/github.com/russross/blackfriday/v2/node.go:116 Node.Type | import binds the vendored package; target declared there |
