use pasd::pr::rules::{Commit, GitRule, RuleKind, check_rules};

#[test]
fn literal_message_rule_matches() {
    let rules = [GitRule {
        kind: RuleKind::Message,
        pattern: "Co-Authored-By: Claude".into(),
        is_regex: false,
    }];
    let commits = [Commit {
        id: "a41c2e9".into(),
        message: "feat: CSV\n\nCo-Authored-By: Claude".into(),
    }];
    let violations = check_rules(&rules, &commits, &[]).unwrap();
    assert_eq!(violations.len(), 1);
    assert_eq!(
        violations[0].text,
        "El commit a41c2e9 tiene «Co-Authored-By: Claude». Corregilo antes de subir."
    );
}
