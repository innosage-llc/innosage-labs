import copy
import json
from pathlib import Path
import tempfile
import unittest

from backend import hosted_deployment as native
from backend import docker_native_deployment as mode
from backend import netpolicy_controller as controller
from backend.verified_dns import provider_record, provider_rrset


def base(environment="synthetic"):
    return native.build_plan(environment, "sha256:" + "1"*64, native.AUTHORITY, "8.8.8.8",
                             {s: s*64 for s in "abc"}, 1000, 1600)


def plan(environment="synthetic"):
    return mode.build_plan(base(environment), "sha256:" + "2"*64,
                           "/private/beta/photo-curator/" + base(environment)["profile"])


def expr(left, right, op="=="):
    return {"match": {"left": left, "right": right, "op": op}}


def readback(policy, element=None):
    # Model-free fixture of pinned nft 1.1.5 JSON shape. Actual Docker
    # acceptance separately supplies the original live namespace readback.
    provider, chains = controller.policy_shape(policy)
    raw = [{"metainfo": {"version": "1.1.5", "json_schema_version": 1}},
           {"table": {"family": "inet", "name": "photo_hosted", "handle": 1}}]
    if provider:
        raw.append({"set": {"family": "inet", "table": "photo_hosted", "name": "provider4",
                           "type": "ipv4_addr", "flags": ["timeout"], "handle": 2,
                           **({"elem": [{"elem": element}]} if element else {})}})
    for name in chains:
        raw.append({"chain": {"family": "inet", "table": "photo_hosted", "name": name,
                             "type": "filter", "hook": name, "prio": -100, "policy": "drop",
                             "handle": 7}})
    for name, rules in chains.items():
        for row in rules:
            if row == ("invalid",):
                parts = [expr({"ct": {"key": "state"}}, "invalid", "in"), {"drop": None}]
            else:
                ipfield, address, portfield, port, states = row
                state = {"set": list(states)} if len(states) > 1 else states[0]
                parts = [expr({"payload": {"protocol": "ip", "field": ipfield}}, address),
                         expr({"payload": {"protocol": "tcp", "field": portfield}},
                              {"range": list(port)} if isinstance(port, tuple) else port),
                         expr({"ct": {"key": "state"}}, state, "==" if isinstance(state, dict) else "in"),
                         {"accept": None}]
            raw.append({"rule": {"family": "inet", "table": "photo_hosted", "chain": name,
                                "expr": parts, "handle": 9}})
    return {"nftables": raw}


class NativePlan(unittest.TestCase):
    def test_both_cohorts_preserve_every_policy(self):
        for environment, count in (("synthetic", 5), ("testers", 7)):
            original = base(environment)
            snapshot = copy.deepcopy(original)
            candidate = mode.build_plan(original, "sha256:" + "2"*64,
                                        "/private/beta/photo-curator/" + base(environment)["profile"])
            self.assertEqual(original, snapshot)
            mode.validate(candidate)
            self.assertEqual(candidate["baseline"]["nft"], original["nft"])
            self.assertEqual(candidate["compose"]["networks"], original["compose"]["networks"])
            controls = {name: value for name, value in candidate["compose"]["services"].items()
                        if name.startswith("netpolicy-")}
            self.assertEqual(len(controls), count)
            for name, control in controls.items():
                label = name.removeprefix("netpolicy-")
                self.assertEqual(control["network_mode"], "service:" + label)
                self.assertEqual(control["cap_drop"], ["ALL"])
                self.assertEqual(control["cap_add"], ["NET_ADMIN"])
                self.assertFalse(control["privileged"])
                self.assertTrue(control["read_only"])
                self.assertEqual(control["user"], "0:0")
                self.assertNotIn("networks", control)
                self.assertNotIn("ports", control)
                self.assertNotIn("pid", control)
                for volume in control["volumes"]:
                    self.assertTrue(volume["source"].startswith("/private/beta/photo-curator/" + base(environment)["profile"] + "/"))
                    self.assertNotIn("/secrets/", volume["source"])
                    self.assertNotIn("/state", volume["source"])
                    self.assertNotIn("docker.sock", volume["source"])
                if label.startswith("relay-"):
                    self.assertEqual(control["group_add"], [original["compose"]["services"][label]["user"].split(":")[1]])
                else:
                    self.assertNotIn("group_add", control)
            for label in original["compose"]["services"]:
                actual = copy.deepcopy(candidate["compose"]["services"][label])
                for m in actual["volumes"]:
                    m["source"] = m["source"].replace("/private/beta", "/srv", 1)
                self.assertEqual(actual.pop("memswap_limit"), actual["mem_limit"])
                self.assertEqual(actual, original["compose"]["services"][label])

    def test_named_volumes_portable_layout_no_shared_host_mounts(self):
        for environment in ("synthetic", "testers"):
            candidate = mode.build_plan(base(environment), "sha256:" + "2"*64,
                                        storage_mode="named-volumes-v1")
            mode.validate(candidate)
            volumes = candidate["volumeLayout"]
            services = candidate["compose"]["services"]
            self.assertEqual(set(volumes), set(candidate["compose"]["volumes"]))
            self.assertIsNone(candidate["mountRoot"])
            for service in services.values():
                for mount in service["volumes"]:
                    self.assertEqual(mount["type"], "volume")
                    self.assertTrue(mount["volume"]["nocopy"])
                    self.assertIn(mount["source"], volumes)
            for slot in "abc":
                label = "worker-" + slot
                self.assertIn("/run/role-config/config.json", services[label]["command"])
                self.assertEqual(volumes[label + "-state"]["uid"], int(services[label]["user"].split(":")[0]))
                self.assertEqual(set(volumes[label + "-secrets"]["files"]),
                                 {"bootstrap", "vault", "trial"} if environment == "testers" or slot == "a"
                                 else {"bootstrap", "vault"})
                self.assertEqual({m["source"] for m in services["netpolicy-" + label]["volumes"]},
                                 {"policy-plan", "policy-" + label + "-input", "policy-" + label + "-output"})
            self.assertEqual(set(volumes["gateway-secrets"]["files"]),
                             {s + "-bootstrap" for s in "abc"} | ({"project"} if environment == "testers" else set()))
            self.assertEqual(volumes["relay-a-target"]["mode"], "2750")
            self.assertEqual(volumes["relay-a-target"]["gid"], int(services["relay-a"]["user"].split(":")[1]))
            relay_target = next(v for v in services["relay-a"]["volumes"] if v["target"] == "/run/provider-target")
            helper_target = next(v for v in services["netpolicy-relay-a"]["volumes"] if v["target"] == "/run/provider-target")
            self.assertEqual(relay_target["source"], helper_target["source"])
            self.assertTrue(relay_target["read_only"])
            self.assertFalse(helper_target["read_only"])
            changed = copy.deepcopy(candidate)
            changed["volumeLayout"]["relay-a-target"]["mode"] = "0777"
            with self.assertRaises(ValueError):
                mode.validate(changed)

    def test_role_private_inputs_match_strict_runtime_reader(self):
        for cohort in ("synthetic", "testers"):
            candidate = mode.build_plan(base(cohort), "sha256:" + "2"*64,
                                        storage_mode="named-volumes-v1")
            layout, services = candidate["volumeLayout"], candidate["compose"]["services"]
            for role in ("gateway", "worker-a", "worker-b", "worker-c"):
                uid, gid = map(int, services[role]["user"].split(":"))
                for suffix in ("config", "secrets"):
                    name = role + "-" + suffix
                    volume = layout[name]
                    with self.subTest(cohort=cohort, volume=name):
                        self.assertEqual((volume["uid"], volume["gid"], volume["mode"]), (0, gid, "2750"))
                        mount, = (v for v in services[role]["volumes"] if v["source"] == name)
                        self.assertTrue(mount["read_only"])
                        for entry in volume["files"].values():
                            self.assertEqual((entry.get("uid"), entry.get("gid"), entry["mode"]),
                                             (uid, gid, "0400"))
            for field, value in (("uid", 0), ("gid", 0), ("mode", "0440")):
                bad = copy.deepcopy(candidate)
                bad["volumeLayout"]["gateway-config"]["files"]["config.json"][field] = value
                with self.assertRaises(ValueError):
                    mode.validate(bad)

    def test_dedicated_loopback_connector_only_has_published_port(self):
        for environment, octet in (("synthetic", 28), ("testers", 30)):
            original = base(environment)
            candidate = mode.build_plan(original, "sha256:" + "2"*64,
                                        storage_mode="named-volumes-v1", ingress_mode=mode.CONNECTOR)
            mode.validate(candidate)
            services = candidate["compose"]["services"]
            self.assertNotIn("ports", services["gateway"])
            self.assertEqual({k for k,v in services.items() if "ports" in v}, {"ingress-connector"})
            inlet = services["ingress-connector"]
            self.assertEqual(inlet["ports"], [f"127.0.0.1:{original['hostIngressPort']}:8745"])
            self.assertEqual(set(inlet["networks"]), {"ingress", "host-inlet"})
            self.assertFalse(candidate["compose"]["networks"]["host-inlet"]["internal"])
            self.assertTrue(candidate["compose"]["networks"]["ingress"]["internal"])
            self.assertEqual({v["target"] for v in inlet["volumes"]}, {"/run/start-gate"})
            self.assertEqual(inlet["cap_drop"], ["ALL"])
            self.assertFalse(inlet["privileged"])
            self.assertIn(f"172.{octet}.2.1", inlet["command"])
            self.assertEqual(services["netpolicy-ingress-connector"]["network_mode"], "service:ingress-connector")
            self.assertIn(f"ip saddr 172.{octet}.2.1 tcp dport 8745",
                          candidate["namespacePolicies"]["ingress-connector"])
            self.assertIn(f"ip daddr 172.{octet}.1.2 tcp dport 8744",
                          candidate["namespacePolicies"]["ingress-connector"])
            self.assertIn(f"ip saddr 172.{octet}.1.3 tcp dport 8744",
                          candidate["namespacePolicies"]["gateway"])
            self.assertNotIn(f"ip saddr 172.{octet}.1.1 tcp dport 8744",
                             candidate["namespacePolicies"]["gateway"])
            for label, policy in original["nft"].items():
                if label != "gateway":
                    self.assertEqual(candidate["namespacePolicies"][label], policy)
            for label, service in services.items():
                if label != "ingress-connector":
                    self.assertNotIn("host-inlet", service.get("networks", {}))
            corrupted = copy.deepcopy(candidate)
            corrupted["compose"]["services"]["ingress-connector"]["ports"] = ["0.0.0.0:18743:8745"]
            with self.assertRaises(ValueError):
                mode.validate(corrupted)

    def test_reject_mutated_control(self):
        for key, val in (("network_mode", "host"), ("privileged", True), ("pid", "host"),
                         ("cap_add", ["NET_ADMIN", "SYS_ADMIN"]), ("image", "mutable:latest"),
                         ("volumes", [{"source": "/var/run/docker.sock", "target": "/sock"}])):
            changed = plan()
            changed["compose"]["services"]["netpolicy-worker-a"][key] = val
            with self.assertRaises(ValueError):
                mode.validate(changed)

    def test_reject_wrong_root_or_same_image(self):
        for root in ("/", "/tmp/../photo-curator/synthetic", "/x/photo-curator/testers", "relative/photo-curator/synthetic"):
            with self.assertRaises(ValueError):
                mode.build_plan(base(), "sha256:" + "2"*64, root)
        with self.assertRaises(ValueError):
            mode.build_plan(base(), "sha256:" + "1"*64, "/tmp/photo-curator/synthetic-v2")

    def test_exact_bundle(self):
        with tempfile.TemporaryDirectory() as folder:
            p = Path(folder) / "bundle"
            mode.write_bundle(plan(), p)
            self.assertEqual(mode.read_bundle(p), plan())
            (p / "worker-a.nft").write_text("flush ruleset")
            with self.assertRaises(ValueError):
                mode.read_bundle(p)

    def test_fresh_namespace_challenge(self):
        p = plan()
        request = mode.prepare_request(p, "gateway", 123, {"gateway": "a"*64, "ingress-adapter": "b"*64}, 1100)
        self.assertEqual(mode.validate_prepare(p, request, "gateway", 123, 1110), request)
        for lbl, ns, now in (("worker-a", 123, 1110), ("gateway", 124, 1110), ("gateway", 123, 1220)):
            with self.assertRaises(ValueError):
                mode.validate_prepare(p, request, lbl, ns, now)

    def test_refresh_binds_same_prepare_namespace_and_slot(self):
        p = plan()
        request = mode.prepare_request(p, "relay-a", 123, {"relay-a": "a"*64}, 1100)
        r = mode.build_refresh(p, request, "a", "8.8.4.4", 1200, 1260, 1201)
        self.assertEqual(mode.validate_refresh(p, request, r, "relay-a", 123, 1202), r["refresh"])
        for label, ns, now in (("relay-b", 123, 1202), ("relay-a", 124, 1202), ("relay-a", 123, 1203)):
            with self.assertRaises(ValueError):
                mode.validate_refresh(p, request, r, label, ns, now)
        wrong = copy.deepcopy(r); wrong["prepareSHA256"] = "f"*64
        with self.assertRaises(ValueError):
            mode.validate_refresh(p, request, wrong, "relay-a", 123, 1202)


class DNSAnswer(unittest.TestCase):
    def test_minimum_ttl_entire_chain(self):
        self.assertEqual(provider_record("api.openai.com. 40 IN CNAME example.net.\n"
                                         "example.net. 20 IN A 8.8.8.8\n", 100),
                         ("8.8.8.8", 100, 120))
        self.assertEqual(provider_record("api.openai.com. 30 IN A 8.8.4.4", 100),
                         ("8.8.4.4", 100, 130))

    def test_reject_incomplete_ambiguous_or_nonpublic(self):
        for text in ("api.openai.com. 60 IN A 127.0.0.1",
                     "api.openai.com. 60 IN CNAME other.example.",
                     "api.openai.com. 60 IN CNAME other.example.\nother.example. 60 IN CNAME api.openai.com.",
                     "api.openai.com. 60 IN A 8.8.8.8\napi.openai.com. 60 IN A 8.8.8.8",
                     "api.openai.com. 60 IN A 8.8.8.8\napi.openai.com. 60 IN A 198.18.0.1",
                     "api.openai.com. 60 IN A 8.8.8.8\napi.openai.com. 60 IN CNAME other.example.",
                     "api.openai.com. 0 IN A 8.8.8.8",
                     "api.openai.com. 60 IN A 8.8.8.8\nother.example. 60 IN A 8.8.4.4"):
            with self.assertRaises(ValueError):
                provider_record(text, 100)


    def test_bounded_whole_rrset_and_preferred(self):
        rows = ["api.openai.com. 40 IN CNAME cdn.example.",
                "cdn.example. 20 IN A 8.8.8.8",
                "cdn.example. 25 IN A 8.8.4.4"]
        import itertools
        for ordering in itertools.permutations(rows):
            text = "\n".join(ordering)
            self.assertEqual(provider_rrset(text), (("8.8.4.4", "8.8.8.8"), 20))
            self.assertEqual(provider_record(text, 100), ("8.8.4.4", 100, 120))
            self.assertEqual(provider_record(text, 100, "8.8.8.8", 3), ("8.8.8.8", 100, 117))
            self.assertEqual(provider_record(text, 100, "1.1.1.1"), ("8.8.4.4", 100, 120))
            for age in (20, -1, True):
                with self.assertRaises(ValueError):
                    provider_record(text, 100, cache_age=age)
        eight = "\n".join(f"api.openai.com. 60 IN A 8.8.8.{i}" for i in range(1, 9))
        self.assertEqual(len(provider_rrset(eight)[0]), 8)
        with self.assertRaises(ValueError):
            provider_rrset(eight + "\napi.openai.com. 60 IN A 8.8.8.9")
        for addr in ("224.0.0.1", "169.254.1.1", "192.0.2.1", "10.0.0.5", "100.64.0.1",
                     "192.0.0.8", "192.0.0.9", "192.0.0.11", "192.88.99.1",
                     "192.31.196.1", "192.52.193.1", "192.175.48.1"):
            with self.assertRaises(ValueError):
                provider_rrset(eight[:-len("8.8.8.8")] + addr)


class PolicyReadback(unittest.TestCase):
    def test_all_exact_tables(self):
        for env in ("synthetic", "testers"):
            for _, policy in base(env)["nft"].items():
                self.assertIsNone(controller.verify_readback(readback(policy), policy))

    def test_provider_expiry(self):
        policy = base()["nft"]["relay-a"]
        element = {"val": "8.8.8.8", "timeout": 58, "expires": 57}
        self.assertEqual(controller.verify_readback(readback(policy, element), policy), element)
        for changed in ({"val": "8.8.8.8"}, {"val": "8.8.8.8", "timeout": 10, "expires": 11}):
            with self.assertRaises(ValueError):
                controller.verify_readback(readback(policy, changed), policy)

    def test_reject_rule_and_policy_drift(self):
        policy = base()["nft"]["worker-a"]
        good = readback(policy)
        for mode_ in ("allow", "port", "state", "extra"):
            changed = copy.deepcopy(good)
            if mode_ == "allow":
                next(x["chain"] for x in changed["nftables"] if "chain" in x)["policy"] = "accept"
            elif mode_ == "extra":
                changed["nftables"].append({"rule": {"family": "inet", "table": "photo_hosted",
                                                      "chain": "output", "expr": [{"accept": None}]}})
            else:
                rule = next(x["rule"] for x in changed["nftables"] if "rule" in x and len(x["rule"]["expr"]) == 4)
                if mode_ == "port":
                    rule["expr"][1]["match"]["right"] = 123
                else:
                    rule["expr"][2]["match"]["op"] = "!="
            with self.assertRaises(ValueError):
                controller.verify_readback(changed, policy)

    def test_control_input_symlink_and_writable_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            p = Path(folder) / "input"
            p.write_bytes(b"{}")
            p.chmod(0o600)
            self.assertEqual(controller.read_file(p), b"{}")
            p.chmod(0o666)
            with self.assertRaises(ValueError):
                controller.read_file(p)
            q = p.parent / "bad"
            q.symlink_to(p)
            with self.assertRaises(OSError):
                controller.read_file(q)


if __name__ == "__main__":
    unittest.main()
